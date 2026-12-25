import { Clock, Effect } from "effect"
import { SqlClient } from "effect/sql"
import { daysAround } from "~/domain/days"
import {
  formatGoalValue,
  goalProgress,
  isExerciseMetric,
  MAX_GOALS,
  metricSuits,
  reaches,
  type Goal,
  type GoalMetric,
  type GoalReading,
} from "~/domain/goals"
import type { GoalInput, GoalPatch } from "~/domain/schema"
import { Invalid, NotFound } from "./errors"
import { CurrentUser, ensureExercise, getExerciseProgress } from "./repo"

/** Goals with a target and a date. The rules are in src/domain/goals.ts; this keeps them and reads their progress from the log. */

type GoalRow = Omit<Goal, "start" | "current"> & { readonly exerciseId: number | null; readonly createdAt: number }

/** A 5 km run is often recorded a few metres short, so this much of the distance is enough. */
const NEARLY = 0.98

/** Every session, however long the history. */
const ALL_SESSIONS = 100_000

/** Everything logged that a goal is about, oldest first. */
const readingsFor = Effect.fn("readingsFor")(function* (goal: Pick<GoalRow, "metric" | "exerciseId" | "distance">) {
  const sql = yield* SqlClient.SqlClient
  const user = yield* CurrentUser

  if (goal.exerciseId === null) {
    return yield* sql<GoalReading>`
      SELECT value, measured_at AS date FROM body_measurements
      WHERE user_id = ${user.id} AND kind = ${goal.metric} ORDER BY measured_at, id`
  }

  // A longer session counts at its average pace, so a 10 km run says something about a 5 km goal.
  if (goal.metric === "cardioTime") {
    const distance = goal.distance ?? 0

    const rows = yield* sql<GoalReading>`
      SELECT s.duration_seconds * ${distance} / s.distance AS value, w.started_at AS date
      FROM workout_sets s JOIN workouts w ON w.id = s.workout_id
      WHERE w.user_id = ${user.id} AND w.finished_at IS NOT NULL AND s.exercise_id = ${goal.exerciseId}
        AND s.set_type != 'warmup' AND s.duration_seconds > 0 AND s.distance > 0 AND s.distance >= ${distance * NEARLY}
      ORDER BY w.started_at, s.id`

    return rows.map((row): GoalReading => ({ ...row, value: Math.round(row.value) }))
  }

  const { points } = yield* getExerciseProgress({ id: goal.exerciseId }, ALL_SESSIONS)

  return points.flatMap((point): ReadonlyArray<GoalReading> => {
    const value = goal.metric === "topSet" ? point.topWeight : point.estimatedOneRepMax

    return value > 0 ? [{ value, date: point.date }] : []
  })
})

const withProgress = Effect.fn("withProgress")(function* (row: GoalRow) {
  const { start, current } = goalProgress(row.metric, yield* readingsFor(row), row.createdAt)
  const { id, metric, exerciseName, distance, target, startDay, targetDay } = row

  return { id, metric, exerciseName, distance, target, startDay, targetDay, start, current } satisfies Goal
})

const goalRows = Effect.fn("goalRows")(function* () {
  const sql = yield* SqlClient.SqlClient
  const user = yield* CurrentUser

  return yield* sql<GoalRow>`
    SELECT g.id, g.metric, g.exercise_id, e.name AS exercise_name, g.distance, g.target, g.start_day, g.target_day, g.created_at
    FROM goals g LEFT JOIN exercises e ON e.id = g.exercise_id
    WHERE g.user_id = ${user.id} ORDER BY g.target_day, g.id`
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

/** A target already met when the goal was set leaves nothing to work toward. */
const checkTarget = Effect.fn("checkTarget")(function* (metric: GoalMetric, target: number, start: GoalReading | null) {
  const user = yield* CurrentUser

  if (start !== null && (target === start.value || reaches(metric, start.value, target, start.value))) {
    return yield* new Invalid({ reason: `You are already at ${formatGoalValue(metric, start.value, user.unit)}, so pick a target beyond it` })
  }
})

export const createGoal = Effect.fn("createGoal")(function* (day: string, input: GoalInput) {
  const sql = yield* SqlClient.SqlClient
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

  yield* checkTarget(input.metric, input.target, goalProgress(input.metric, readings, createdAt).start)

  const rows = yield* sql<{ id: number }>`
    INSERT INTO goals (user_id, metric, exercise_id, distance, target, start_day, target_day, created_at)
    VALUES (${user.id}, ${input.metric}, ${exerciseId}, ${distance}, ${input.target}, ${day}, ${input.targetDay}, ${createdAt})
    RETURNING id`

  return yield* withProgress(yield* ownedGoal(rows[0]!.id))
})

/** Changes a goal's target or date. It keeps where it started, so its pace is worked out over the whole time. */
export const updateGoal = Effect.fn("updateGoal")(function* (goalId: number, day: string, patch: GoalPatch) {
  const sql = yield* SqlClient.SqlClient
  const row = yield* ownedGoal(goalId)
  const next = { target: patch.target ?? row.target, targetDay: patch.targetDay ?? row.targetDay }

  if (next.targetDay !== row.targetDay) yield* checkDays(day, next.targetDay)

  if (next.target !== row.target) yield* checkTarget(row.metric, next.target, (yield* withProgress(row)).start)

  yield* sql`UPDATE goals SET target = ${next.target}, target_day = ${next.targetDay} WHERE id = ${row.id}`

  return yield* withProgress({ ...row, ...next })
})

export const deleteGoal = Effect.fn("deleteGoal")(function* (goalId: number) {
  const sql = yield* SqlClient.SqlClient
  const row = yield* ownedGoal(goalId)
  yield* sql`DELETE FROM goals WHERE id = ${row.id}`
})
