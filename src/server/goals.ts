import { Clock, Effect } from "effect"
import { effect } from "reylo/effect"
import { daysAround } from "~/domain/days"
import {
  fixedDirection,
  formatGoalValue,
  goalProgress,
  isExerciseMetric,
  MAX_GOALS,
  metricSuits,
  reaches,
  type Goal,
  type GoalDirection,
  type GoalMetric,
  type GoalReading,
} from "~/domain/goals"
import { estimateOneRepMax } from "~/domain/progression"
import type { GoalInput, GoalPatch } from "~/domain/schema"
import { Invalid, NotFound } from "./errors"
import { CurrentUser, ensureExercise } from "./repo"
import goalAdd from "./sql/goals/add.sql"
import goalDelete from "./sql/goals/delete.sql"
import goalList from "./sql/goals/list.sql"
import goalReadingsBody from "./sql/goals/readings_body.sql"
import goalReadingsCardio from "./sql/goals/readings_cardio.sql"
import goalReadingsSets from "./sql/goals/readings_sets.sql"
import goalUpdate from "./sql/goals/update.sql"

/** Goals with a target and a date. The rules are in src/domain/goals.ts; this keeps them and reads their progress from the log. */

type GoalRow = Omit<Goal, "start" | "current"> & { readonly exerciseId: number | null; readonly createdAt: number }

/** A 5 km run is often recorded a few metres short, so this much of the distance is enough. */
const NEARLY = 0.98

/**
 * Everything logged that a goal is about, oldest first. A set counts from when it was logged, not from when
 * its workout started, so a goal set mid-workout has the sets before it as its start and those after as progress.
 */
const readingsFor = Effect.fn("readingsFor")(function* (goal: Pick<GoalRow, "metric" | "exerciseId" | "distance">) {
  const user = yield* CurrentUser

  if (goal.exerciseId === null) {
    return yield* effect(goalReadingsBody, { userId: user.id, kind: goal.metric })
  }

  // A longer session counts at its average pace, so a 10 km run says something about a 5 km goal.
  if (goal.metric === "cardioTime") {
    const distance = goal.distance ?? 0

    const rows = yield* effect(goalReadingsCardio, {
      userId: user.id,
      exerciseId: goal.exerciseId,
      distance,
      atLeast: distance * NEARLY,
    })

    return rows.map((row): GoalReading => ({ ...row, value: Math.round(row.value) }))
  }

  const sets = yield* effect(goalReadingsSets, { userId: user.id, exerciseId: goal.exerciseId })

  return sets.map((set): GoalReading => ({
    value: goal.metric === "topSet" ? set.weight : estimateOneRepMax(set.weight, set.reps),
    date: set.date,
  }))
})

const withProgress = Effect.fn("withProgress")(function* (row: GoalRow) {
  const { start, current } = goalProgress(row.metric, yield* readingsFor(row), row.createdAt)
  const { id, metric, direction, exerciseName, distance, target, startDay, targetDay } = row

  return { id, metric, direction, exerciseName, distance, target, startDay, targetDay, start, current } satisfies Goal
})

const goalRows = Effect.fn("goalRows")(function* () {
  const user = yield* CurrentUser

  const rows = yield* effect(goalList, { userId: user.id })

  return rows.map((row): GoalRow => ({
    ...row,
    // SAFETY: goals are written only with a metric from GoalInput's schema.
    metric: row.metric as GoalMetric,
    // SAFETY: goals are written only with a direction from createGoal and updateGoal, which take no other.
    direction: row.direction as GoalDirection,
  }))
})

const ownedGoal = Effect.fn("ownedGoal")(function* (goalId: number) {
  return (yield* goalRows()).find((row) => row.id === goalId) ?? (yield* new NotFound({ what: `Goal ${goalId}` }))
})

/** The user's goals with their progress, the nearest date first. */
export const listGoals = Effect.fn("listGoals")(function* () {
  return yield* Effect.forEach(yield* goalRows(), withProgress)
})

/** `day` is the user's today, which has to be today somewhere, so a goal's line starts where it should. */
const checkDays = Effect.fn("checkDays")(function* (day: string, targetDay: string) {
  const around = daysAround(yield* Clock.currentTimeMillis)

  if (day < around.from || day > around.to) return yield* new Invalid({ reason: `${day} is not today` })

  if (targetDay <= day) return yield* new Invalid({ reason: "The date has to be after today" })
})

interface Aim {
  readonly metric: GoalMetric
  readonly direction: GoalDirection
  readonly target: number
}

/** A target already met leaves nothing to work toward, and is more likely to mean the goal should go the other way. */
const checkTarget = Effect.fn("checkTarget")(function* ({ metric, direction, target }: Aim, reached: ReadonlyArray<GoalReading | null>) {
  const user = yield* CurrentUser
  const met = reached.find((reading) => reading !== null && reaches(direction, reading.value, target))

  if (!met) return

  const turn = fixedDirection(metric) === null ? `, or have it go ${direction === "down" ? "up" : "down"}` : ""

  return yield* new Invalid({ reason: `You are already at ${formatGoalValue(metric, met.value, user.unit)}, so pick a target beyond it${turn}` })
})

/** Which way a new goal goes: what its metric says, what the user said, or toward the target from where they are. */
const directionFor = Effect.fn("directionFor")(function* (input: GoalInput, start: GoalReading | null) {
  const known = fixedDirection(input.metric) ?? input.direction

  if (known) return known

  if (start === null) return yield* new Invalid({ reason: "Nothing recent is logged for this, so say whether it should go up or down" })

  return input.target < start.value ? "down" : "up"
})

export const createGoal = Effect.fn("createGoal")(function* (day: string, input: GoalInput) {
  const user = yield* CurrentUser
  const timed = input.metric === "cardioTime"
  const distance = timed ? (input.distance ?? null) : null

  yield* checkDays(day, input.targetDay)

  if ((yield* goalRows()).length >= MAX_GOALS) {
    return yield* new Invalid({ reason: `You have ${MAX_GOALS} goals, which is the most there can be. Remove one first` })
  }

  if (timed && distance === null) return yield* new Invalid({ reason: "A cardio time needs a distance" })

  let exerciseId: number | null = null

  if (isExerciseMetric(input.metric)) {
    if (input.exercise === undefined) return yield* new Invalid({ reason: "Pick an exercise for the goal" })

    if (!metricSuits(input.metric, input.exercise)) {
      return yield* new Invalid({ reason: timed ? `${input.exercise} is not cardio, so it has no time over a distance` : `${input.exercise} is cardio, so give it a cardio time` })
    }

    exerciseId = yield* ensureExercise(input.exercise)
  }

  const createdAt = yield* Clock.currentTimeMillis
  const readings = yield* readingsFor({ metric: input.metric, exerciseId, distance })

  const { start } = goalProgress(input.metric, readings, createdAt)
  const direction = yield* directionFor(input, start)

  yield* checkTarget({ metric: input.metric, direction, target: input.target }, [start])

  const added = yield* effect(goalAdd, {
    userId: user.id,
    metric: input.metric,
    direction,
    exerciseId,
    distance,
    target: input.target,
    startDay: day,
    targetDay: input.targetDay,
    createdAt,
  })

  return yield* withProgress(yield* ownedGoal(added.id))
})

/**
 * Changes a goal's target, date or direction. It keeps where it started, so its pace is worked out over the
 * whole time, unless it is turned around: then it starts again from where the user is now.
 */
export const updateGoal = Effect.fn("updateGoal")(function* (goalId: number, day: string, patch: GoalPatch) {
  const row = yield* ownedGoal(goalId)
  const direction = fixedDirection(row.metric) ?? patch.direction ?? row.direction
  const turned = direction !== row.direction

  const next = {
    ...row,
    direction,
    target: patch.target ?? row.target,
    targetDay: patch.targetDay ?? row.targetDay,
    startDay: turned ? day : row.startDay,
    createdAt: turned ? yield* Clock.currentTimeMillis : row.createdAt,
  }

  if (turned || next.targetDay !== row.targetDay) yield* checkDays(day, next.targetDay)

  const goal = yield* withProgress(next)

  if (turned || next.target !== row.target) yield* checkTarget(next, [goal.current, goal.start])

  yield* effect(goalUpdate, {
    id: row.id,
    target: next.target,
    targetDay: next.targetDay,
    direction: next.direction,
    startDay: next.startDay,
    createdAt: next.createdAt,
  })

  return goal
})

export const deleteGoal = Effect.fn("deleteGoal")(function* (goalId: number) {
  const row = yield* ownedGoal(goalId)
  yield* effect(goalDelete, { id: row.id })
})
