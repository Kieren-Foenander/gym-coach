import { Clock, Context, Effect, Option, Schema } from "effect"
import { SqlClient } from "effect/sql"
import type { Fragment } from "effect/sql/Statement"
import { catalogByName, isCardio, muscleGroupFor, type KnownExercise } from "~/domain/catalog"
import {
  estimateOneRepMax,
  evaluateProgression,
  formatWeight,
} from "~/domain/progression"
import type {
  AdjustmentSource,
  Direction,
  ExercisePrescription,
  MeasurementInput,
  MeasurementKind,
  PlanExercisePatch,
  PlanInput,
  ProfilePatch,
  SetInput,
  Unit,
} from "~/domain/schema"
import { StreakGoals } from "~/domain/schema"
import {
  activeGoals,
  EXERCISE_NAME_SEPARATOR,
  kindFromPackedNames,
  normaliseGoal,
  type StreakGoal,
  type WorkoutKind,
} from "~/domain/streaks"
import type { SetType } from "~/domain/sets"
import { movedInDay, supersetsFromLinks, tidySupersets, withLink, type SupersetGroup } from "~/domain/supersets"
import { Invalid, NotFound } from "./errors"
import { atomically } from "./atomically"

// ---------------------------------------------------------------- models

export interface User {
  readonly id: string
  readonly email: string
  readonly displayName: string
  readonly unit: Unit
  readonly goal: string
  readonly trainingContext: string
  /** Daily targets for the food log, or null when none is set. */
  readonly calorieTarget: number | null
  readonly proteinTarget: number | null
  /** What the streaks count, the first one leading. Never empty: with none saved it is the default. */
  readonly streakGoals: ReadonlyArray<StreakGoal>
}

/** A users row as the database returns it, with the streak goals still as JSON. */
export type UserRow = Omit<User, "streakGoals"> & { readonly streakGoals: string }

const decodeGoals = Schema.decodeUnknownOption(StreakGoals)

const parseGoals = (json: string): ReadonlyArray<StreakGoal> | undefined => {
  if (json === "") return undefined

  try {
    return Option.getOrUndefined(decodeGoals(JSON.parse(json)))
  } catch {
    return undefined
  }
}

export const toUser = (row: UserRow): User => ({ ...row, streakGoals: activeGoals(parseGoals(row.streakGoals)) })

export class CurrentUser extends Context.Service<CurrentUser, User>()("gym/CurrentUser") {}

export interface PlanExercise {
  readonly id: number
  readonly planDayId: number
  readonly exerciseId: number
  readonly exerciseName: string
  readonly muscleGroup: string
  readonly position: number
  readonly sets: number
  readonly repMin: number
  readonly repMax: number
  readonly targetWeight: number | null
  readonly increment: number
  readonly restSeconds: number
  readonly notes: string
  readonly autoProgress: boolean
  readonly missStreak: number
  /** The superset it is in on its day, numbered from the top, or null when it is done on its own. */
  readonly superset: number | null
}

export interface PlanDay {
  readonly id: number
  readonly position: number
  readonly name: string
  readonly exercises: ReadonlyArray<PlanExercise>
}

export interface Plan {
  readonly id: number
  readonly name: string
  readonly description: string
  readonly source: "user" | "ai"
  readonly createdAt: number
  readonly days: ReadonlyArray<PlanDay>
}

export interface WorkoutSet {
  readonly id: number
  readonly exerciseId: number
  readonly planExerciseId: number | null
  readonly setNumber: number
  readonly weight: number
  readonly reps: number
  readonly rpe: number | null
  /** Set for cardio, which is logged by time. */
  readonly durationSeconds: number | null
  readonly distance: number | null
  /** What the user wrote on the set while doing it. Empty when nothing. */
  readonly note: string
  readonly type: SetType
}

export interface Workout {
  readonly id: number
  readonly planDayId: number | null
  readonly name: string
  readonly startedAt: number
  readonly finishedAt: number | null
  readonly notes: string
}

/** The totals leave warm-ups out. */
export interface WorkoutSummary extends Workout {
  readonly setCount: number
  readonly volume: number
}

/** Every finished workout counted together: how many, their sets, and the weight lifted in them. */
export interface WorkoutTotals {
  readonly workouts: number
  readonly sets: number
  readonly volume: number
}

export interface Adjustment {
  readonly id: number
  readonly exerciseId: number
  readonly exerciseName: string
  readonly workoutId: number | null
  readonly source: AdjustmentSource
  readonly oldWeight: number | null
  readonly newWeight: number | null
  readonly reason: string
  readonly createdAt: number
}

export interface CoachNote {
  readonly id: number
  readonly body: string
  readonly createdAt: number
}

export type PreviousSet = Pick<WorkoutSet, "weight" | "reps" | "durationSeconds" | "distance" | "type">

export interface WorkoutExercise {
  readonly exerciseId: number
  readonly exerciseName: string
  readonly target: PlanExercise | null
  readonly sets: ReadonlyArray<WorkoutSet>
  /** The planned exercise this one stands in for, when it was swapped in for this workout. */
  readonly swappedFrom: string | null
  /** What the user wrote on this exercise during this workout. Empty when nothing. */
  readonly note: string
  /** What was done for this exercise in the most recent earlier workout, without its warm-ups. */
  readonly previous: ReadonlyArray<PreviousSet>
}

/** Heart rate and energy from Apple Health, for a workout a Health workout was recorded during. */
export interface WorkoutHealth {
  readonly energyKcal: number | null
  readonly avgHeartRate: number | null
}

export interface WorkoutDetail {
  readonly workout: Workout
  readonly exercises: ReadonlyArray<WorkoutExercise>
  readonly adjustments: ReadonlyArray<Adjustment>
  /** Exercises where this workout beat every earlier one on estimated one-rep max. */
  readonly records: ReadonlyArray<number>
  readonly health: WorkoutHealth | null
}

// ---------------------------------------------------------------- helpers

const sqlClient = SqlClient.SqlClient
const now = Clock.currentTimeMillis
const defaultIncrement = (unit: Unit) => (unit === "kg" ? 2.5 : 5)

type PlanExerciseRow = Omit<PlanExercise, "autoProgress"> & { readonly autoProgress: number }

const toPlanExercise = (row: PlanExerciseRow): PlanExercise => ({
  ...row,
  muscleGroup: muscleGroupFor(row.exerciseName, row.muscleGroup),
  autoProgress: row.autoProgress === 1,
})

const PLAN_EXERCISE_COLUMNS = `pe.id, pe.plan_day_id, pe.exercise_id, e.name AS exercise_name, e.muscle_group,
  pe.position, pe.sets, pe.rep_min, pe.rep_max, pe.target_weight, pe.increment, pe.rest_seconds, pe.notes,
  pe.auto_progress, pe.miss_streak, pe.superset_group AS superset`

const checkSupersetLinks = (exercises: ReadonlyArray<ExercisePrescription>) =>
  exercises[0]?.supersetWithPrevious
    ? Effect.fail(new Invalid({ reason: `${exercises[0].exercise} comes first on its day, so there is no exercise before it to superset with` }))
    : Effect.void

/** Whether a workout_sets row counts in totals, charts and bests: anything but a warm-up (countsInTotals in src/domain/sets.ts). */
const COUNTED = `s.set_type != 'warmup'`

/**
 * Whether a workout_sets row says anything about what the user can lift, for charts, bests and goals. A weight
 * no rep went up with does not. Cardio and timed carries have no reps either, but a weight of 0, a time or a distance.
 */
const PERFORMED = `(s.reps > 0 OR s.weight = 0 OR s.duration_seconds > 0 OR s.distance > 0)`

const checkRepRange = (repMin: number, repMax: number) =>
  repMin > repMax
    ? Effect.fail(new Invalid({ reason: `Rep range ${repMin}-${repMax} is upside down` }))
    : Effect.void

// ---------------------------------------------------------------- profile

export const updateProfile = Effect.fn("updateProfile")(function* (patch: ProfilePatch) {
  const sql = yield* sqlClient
  const user = yield* CurrentUser

  const next = {
    displayName: patch.displayName ?? user.displayName,
    unit: patch.unit ?? user.unit,
    goal: patch.goal ?? user.goal,
    trainingContext: patch.trainingContext ?? user.trainingContext,
    // Null clears a target, so only a target left out of the patch keeps its value.
    calorieTarget: patch.calorieTarget === undefined ? user.calorieTarget : patch.calorieTarget,
    proteinTarget: patch.proteinTarget === undefined ? user.proteinTarget : patch.proteinTarget,
    streakGoals: patch.streakGoals ? patch.streakGoals.map(normaliseGoal) : user.streakGoals,
  }

  // Goals are only written when they are what changes, so an account that never chose any keeps
  // following the default rather than a copy of it.
  const goals = patch.streakGoals ? JSON.stringify(next.streakGoals) : null

  yield* sql`UPDATE users SET display_name = ${next.displayName}, unit = ${next.unit}, goal = ${next.goal},
    training_context = ${next.trainingContext}, calorie_target = ${next.calorieTarget},
    protein_target = ${next.proteinTarget}, streak_goals = COALESCE(${goals}, streak_goals) WHERE id = ${user.id}`

  return { ...user, ...next } satisfies User
})

// ---------------------------------------------------------------- exercises

/**
 * The user's row for an exercise, created if it is new. A name the library knows is stored
 * with the library's spelling and muscle group, whatever was typed.
 */
export const ensureExercise = Effect.fn("ensureExercise")(function* (name: string, muscleGroup = "") {
  const sql = yield* sqlClient
  const user = yield* CurrentUser
  const entry = catalogByName(name)
  const group = entry?.primary[0] ?? muscleGroup

  const rows = yield* sql<{ id: number }>`
    INSERT INTO exercises (user_id, name, muscle_group) VALUES (${user.id}, ${entry?.name ?? name}, ${group})
    ON CONFLICT (user_id, name) DO UPDATE SET
      muscle_group = CASE WHEN excluded.muscle_group != '' THEN excluded.muscle_group ELSE muscle_group END
    RETURNING id`

  return rows[0]!.id
})

/** Finds an exercise by name, creating it if it is new. An existing exercise keeps its own muscle group. */
const exerciseIdFor = Effect.fn("exerciseIdFor")(function* (name: string, muscleGroupIfNew: string) {
  const sql = yield* sqlClient
  const user = yield* CurrentUser

  const known = yield* sql<{ id: number }>`
    SELECT id FROM exercises WHERE user_id = ${user.id} AND name = ${name}`

  return known[0]?.id ?? (yield* ensureExercise(name, muscleGroupIfNew))
})

export const listExercises = Effect.fn("listExercises")(function* () {
  const sql = yield* sqlClient
  const user = yield* CurrentUser

  const rows = yield* sql<KnownExercise>`
    SELECT e.id, e.name, e.muscle_group, MAX(w.started_at) AS last_performed_at
    FROM exercises e
    LEFT JOIN workout_sets s ON s.exercise_id = e.id
    LEFT JOIN workouts w ON w.id = s.workout_id
    WHERE e.user_id = ${user.id}
    GROUP BY e.id ORDER BY e.name`

  return rows.map((row): KnownExercise => ({ ...row, muscleGroup: muscleGroupFor(row.name, row.muscleGroup) }))
})

// ---------------------------------------------------------------- plans

export const getActivePlan = Effect.fn("getActivePlan")(function* () {
  const sql = yield* sqlClient
  const user = yield* CurrentUser

  const plans = yield* sql<Omit<Plan, "days">>`
    SELECT id, name, description, source, created_at FROM plans
    WHERE user_id = ${user.id} AND status = 'active' ORDER BY id DESC LIMIT 1`

  const plan = plans[0]

  if (!plan) return null

  const days = yield* sql<Omit<PlanDay, "exercises">>`
    SELECT id, position, name FROM plan_days WHERE plan_id = ${plan.id} ORDER BY position, id`

  const exercises = yield* sql<PlanExerciseRow>`
    SELECT ${sql.unsafe(PLAN_EXERCISE_COLUMNS)}
    FROM plan_exercises pe
    JOIN plan_days d ON d.id = pe.plan_day_id
    JOIN exercises e ON e.id = pe.exercise_id
    WHERE d.plan_id = ${plan.id} ORDER BY pe.position, pe.id`

  return {
    ...plan,
    days: days.map((day) => ({
      ...day,
      exercises: exercises.filter((row) => row.planDayId === day.id).map(toPlanExercise),
    })),
  } satisfies Plan
})

/** The statement that adds an exercise to a plan day, for the caller to run on its own or with others. Makes the exercise if it is new. */
const planExerciseInsert = Effect.fn("planExerciseInsert")(function* (
  planDayId: Fragment,
  position: number,
  input: ExercisePrescription,
  superset: SupersetGroup = null,
) {
  const sql = yield* sqlClient
  const user = yield* CurrentUser
  yield* checkRepRange(input.repMin, input.repMax)
  const exerciseId = yield* ensureExercise(input.exercise, input.muscleGroup ?? "")

  return sql<{ id: number }>`
    INSERT INTO plan_exercises
      (plan_day_id, exercise_id, position, sets, rep_min, rep_max, target_weight, increment, rest_seconds, notes, auto_progress,
        superset_group)
    VALUES (${planDayId}, ${exerciseId}, ${position}, ${input.sets}, ${input.repMin}, ${input.repMax},
      ${input.targetWeight ?? null}, ${input.increment ?? defaultIncrement(user.unit)}, ${input.restSeconds ?? 120},
      ${input.notes ?? ""}, ${input.autoProgress === false || isCardio(input.exercise) ? 0 : 1}, ${superset})
    RETURNING id`
})

/**
 * Creates a plan and makes it the active one. The previous active plan is archived, not deleted.
 * It is all one write, so a failure leaves the previous plan active and no part of the new one.
 */
export const createPlan = Effect.fn("createPlan")(function* (input: PlanInput, source: "user" | "ai") {
  const sql = yield* sqlClient
  const user = yield* CurrentUser

  for (const day of input.days) {
    for (const exercise of day.exercises) yield* checkRepRange(exercise.repMin, exercise.repMax)

    yield* checkSupersetLinks(day.exercises)
  }

  // Statements written together cannot pass ids on, so each finds its parent: a new row has the highest id.
  const planId = sql`(SELECT MAX(id) FROM plans WHERE user_id = ${user.id})`

  const writes = [
    sql<{ id: number }>`UPDATE plans SET status = 'archived' WHERE user_id = ${user.id} AND status = 'active'`,
    sql<{ id: number }>`
      INSERT INTO plans (user_id, name, description, source, created_at)
      VALUES (${user.id}, ${input.name}, ${input.description ?? ""}, ${source}, ${yield* now})`,
  ]

  for (const [dayIndex, day] of input.days.entries()) {
    writes.push(sql`INSERT INTO plan_days (plan_id, position, name) VALUES (${planId}, ${dayIndex}, ${day.name})`)

    const planDayId = sql`(SELECT id FROM plan_days WHERE plan_id = ${planId} AND position = ${dayIndex})`
    const supersets = supersetsFromLinks(day.exercises.map((exercise) => exercise.supersetWithPrevious === true))

    for (const [index, exercise] of day.exercises.entries()) {
      writes.push(yield* planExerciseInsert(planDayId, index, exercise, supersets[index]))
    }
  }

  yield* atomically(writes)

  return (yield* getActivePlan())!
})

const ownedPlanDay = Effect.fn("ownedPlanDay")(function* (planDayId: number) {
  const sql = yield* sqlClient
  const user = yield* CurrentUser

  const rows = yield* sql<{ id: number; name: string; planId: number }>`
    SELECT d.id, d.name, d.plan_id FROM plan_days d JOIN plans p ON p.id = d.plan_id
    WHERE d.id = ${planDayId} AND p.user_id = ${user.id}`

  return rows[0] ?? (yield* new NotFound({ what: `Plan day ${planDayId}` }))
})

const ownedPlanExercise = Effect.fn("ownedPlanExercise")(function* (planExerciseId: number) {
  const sql = yield* sqlClient
  const user = yield* CurrentUser

  const rows = yield* sql<PlanExerciseRow>`
    SELECT ${sql.unsafe(PLAN_EXERCISE_COLUMNS)}
    FROM plan_exercises pe
    JOIN plan_days d ON d.id = pe.plan_day_id
    JOIN plans p ON p.id = d.plan_id
    JOIN exercises e ON e.id = pe.exercise_id
    WHERE pe.id = ${planExerciseId} AND p.user_id = ${user.id}`

  const row = rows[0]

  return row ? toPlanExercise(row) : yield* new NotFound({ what: `Plan exercise ${planExerciseId}` })
})

/** A day's exercises in order, with the superset each is in. */
const dayOrder = Effect.fn("dayOrder")(function* (planDayId: number) {
  const sql = yield* sqlClient

  return yield* sql<{ id: number; superset: SupersetGroup }>`
    SELECT id, superset_group AS superset FROM plan_exercises WHERE plan_day_id = ${planDayId} ORDER BY position, id`
})

/**
 * Saves a day's order and supersets, and takes an exercise off the day if one is given, as one write.
 * Numbers saved only part of the way would join supersets that are next to each other for good.
 */
const saveDayOrder = Effect.fn("saveDayOrder")(function* (
  ids: ReadonlyArray<number>,
  supersets: ReadonlyArray<SupersetGroup>,
  removedId?: number,
) {
  const sql = yield* sqlClient

  const updates = ids.map(
    (id, position) =>
      sql`UPDATE plan_exercises SET position = ${position}, superset_group = ${supersets[position] ?? null} WHERE id = ${id}`,
  )

  yield* atomically(removedId === undefined ? updates : [sql`DELETE FROM plan_exercises WHERE id = ${removedId}`, ...updates])
})

/** Puts an exercise in a superset with the one before it on its day, or parts them. */
const linkToPrevious = Effect.fn("linkToPrevious")(function* (planDayId: number, planExerciseId: number, linked: boolean) {
  const day = yield* dayOrder(planDayId)
  const index = day.findIndex((row) => row.id === planExerciseId)

  yield* saveDayOrder(day.map((row) => row.id), withLink(day.map((row) => row.superset), index, linked))
})

export const addPlanDay = Effect.fn("addPlanDay")(function* (name: string) {
  const sql = yield* sqlClient
  const plan = yield* getActivePlan()

  if (!plan) {
    const created = yield* createPlan({ name: "My plan", days: [{ name, exercises: [] }] }, "user")

    return created.days[0]!.id
  }

  const position = Math.max(-1, ...plan.days.map((day) => day.position)) + 1

  const rows = yield* sql<{ id: number }>`
    INSERT INTO plan_days (plan_id, position, name) VALUES (${plan.id}, ${position}, ${name}) RETURNING id`

  return rows[0]!.id
})

/** Where an item lands after moving one place up or down a list. Null when it is already at that end. */
const moved = (ids: ReadonlyArray<number>, id: number, direction: Direction): ReadonlyArray<number> | null => {
  const from = ids.indexOf(id)
  const to = direction === "up" ? from - 1 : from + 1

  if (from === -1 || to < 0 || to >= ids.length) return null

  return ids.map((current, index) => (index === from ? ids[to]! : index === to ? id : current))
}

export const movePlanDay = Effect.fn("movePlanDay")(function* (planDayId: number, direction: Direction) {
  const sql = yield* sqlClient
  const day = yield* ownedPlanDay(planDayId)

  const siblings = yield* sql<{ id: number }>`
    SELECT id FROM plan_days WHERE plan_id = ${day.planId} ORDER BY position, id`

  const order = moved(siblings.map((row) => row.id), day.id, direction)

  if (!order) return

  yield* Effect.forEach(order, (id, position) => sql`UPDATE plan_days SET position = ${position} WHERE id = ${id}`)
})

export const movePlanExercise = Effect.fn("movePlanExercise")(function* (
  planExerciseId: number,
  direction: Direction,
) {
  const exercise = yield* ownedPlanExercise(planExerciseId)
  const day = yield* dayOrder(exercise.planDayId)
  const order = movedInDay(day.map((row) => row.superset), day.findIndex((row) => row.id === exercise.id), direction)

  if (!order) return

  const rows = order.map((index) => day[index]!)

  yield* saveDayOrder(rows.map((row) => row.id), tidySupersets(rows.map((row) => row.superset)))
})

export const removePlanDay = Effect.fn("removePlanDay")(function* (planDayId: number) {
  const sql = yield* sqlClient
  const day = yield* ownedPlanDay(planDayId)
  yield* sql`DELETE FROM plan_exercises WHERE plan_day_id = ${day.id}`
  yield* sql`DELETE FROM plan_days WHERE id = ${day.id}`
})

export const addPlanExercise = Effect.fn("addPlanExercise")(function* (
  planDayId: number,
  input: ExercisePrescription,
) {
  const sql = yield* sqlClient
  const day = yield* ownedPlanDay(planDayId)

  const existing = yield* dayOrder(day.id)

  if (existing.length === 0) yield* checkSupersetLinks([input])

  const rows = yield* sql<{ next: number }>`
    SELECT COALESCE(MAX(position), -1) + 1 AS next FROM plan_exercises WHERE plan_day_id = ${day.id}`

  const added = yield* yield* planExerciseInsert(sql`${day.id}`, rows[0]!.next, input)
  const id = added[0]!.id

  if (input.supersetWithPrevious) yield* linkToPrevious(day.id, id, true)

  return yield* ownedPlanExercise(id)
})

export const removePlanExercise = Effect.fn("removePlanExercise")(function* (planExerciseId: number) {
  const existing = yield* ownedPlanExercise(planExerciseId)
  const left = (yield* dayOrder(existing.planDayId)).filter((row) => row.id !== existing.id)

  // A superset left with one exercise is no longer one.
  yield* saveDayOrder(left.map((row) => row.id), tidySupersets(left.map((row) => row.superset)), existing.id)

  return existing
})

const recordAdjustment = Effect.fn("recordAdjustment")(function* (entry: {
  readonly exerciseId: number
  readonly workoutId: number | null
  readonly source: AdjustmentSource
  readonly oldWeight: number | null
  readonly newWeight: number | null
  readonly reason: string
}) {
  const sql = yield* sqlClient
  const user = yield* CurrentUser
  yield* sql`
    INSERT INTO adjustments (user_id, exercise_id, workout_id, source, old_weight, new_weight, reason, created_at)
    VALUES (${user.id}, ${entry.exerciseId}, ${entry.workoutId}, ${entry.source}, ${entry.oldWeight},
      ${entry.newWeight}, ${entry.reason}, ${yield* now})`
})

/** Changes a prescription. A changed target weight is recorded as an adjustment so the user can see why. */
export const updatePlanExercise = Effect.fn("updatePlanExercise")(function* (
  planExerciseId: number,
  patch: PlanExercisePatch,
  source: AdjustmentSource,
  reason?: string,
) {
  const sql = yield* sqlClient
  const user = yield* CurrentUser
  const existing = yield* ownedPlanExercise(planExerciseId)

  const next = {
    sets: patch.sets ?? existing.sets,
    repMin: patch.repMin ?? existing.repMin,
    repMax: patch.repMax ?? existing.repMax,
    targetWeight: patch.targetWeight === undefined ? existing.targetWeight : patch.targetWeight,
    increment: patch.increment ?? existing.increment,
    restSeconds: patch.restSeconds ?? existing.restSeconds,
    notes: patch.notes ?? existing.notes,
    autoProgress: patch.autoProgress ?? existing.autoProgress,
  }

  yield* checkRepRange(next.repMin, next.repMax)

  if (patch.supersetWithPrevious && (yield* dayOrder(existing.planDayId))[0]?.id === existing.id) {
    return yield* new Invalid({ reason: `${existing.exerciseName} comes first on its day, so there is no exercise before it to superset with` })
  }

  const weightChanged = next.targetWeight !== existing.targetWeight
  yield* sql`
    UPDATE plan_exercises SET sets = ${next.sets}, rep_min = ${next.repMin}, rep_max = ${next.repMax},
      target_weight = ${next.targetWeight}, increment = ${next.increment}, rest_seconds = ${next.restSeconds},
      notes = ${next.notes}, auto_progress = ${next.autoProgress ? 1 : 0},
      miss_streak = ${weightChanged ? 0 : existing.missStreak}
    WHERE id = ${existing.id}`

  if (patch.supersetWithPrevious !== undefined) yield* linkToPrevious(existing.planDayId, existing.id, patch.supersetWithPrevious)

  const prescriptionChanged =
    next.sets !== existing.sets || next.repMin !== existing.repMin || next.repMax !== existing.repMax

  if (weightChanged || (prescriptionChanged && source === "ai")) {
    const describe = (weight: number | null) => (weight === null ? "unset" : `${formatWeight(weight)} ${user.unit}`)

    const summary = weightChanged
      ? `Target changed from ${describe(existing.targetWeight)} to ${describe(next.targetWeight)}`
      : `Now ${next.sets} × ${next.repMin}-${next.repMax} (was ${existing.sets} × ${existing.repMin}-${existing.repMax})`

    yield* recordAdjustment({
      exerciseId: existing.exerciseId,
      workoutId: null,
      source,
      oldWeight: existing.targetWeight,
      newWeight: next.targetWeight,
      reason: reason?.trim() ? reason.trim() : summary,
    })
  }

  return yield* ownedPlanExercise(existing.id)
})

// ---------------------------------------------------------------- workouts

const WORKOUT_COLUMNS = `id, plan_day_id, name, started_at, finished_at, notes`

const ownedWorkout = Effect.fn("ownedWorkout")(function* (workoutId: number) {
  const sql = yield* sqlClient
  const user = yield* CurrentUser

  const rows = yield* sql<Workout>`
    SELECT ${sql.unsafe(WORKOUT_COLUMNS)} FROM workouts WHERE id = ${workoutId} AND user_id = ${user.id}`

  return rows[0] ?? (yield* new NotFound({ what: `Workout ${workoutId}` }))
})

export const getActiveWorkout = Effect.fn("getActiveWorkout")(function* () {
  const sql = yield* sqlClient
  const user = yield* CurrentUser

  const rows = yield* sql<Workout>`
    SELECT ${sql.unsafe(WORKOUT_COLUMNS)} FROM workouts
    WHERE user_id = ${user.id} AND finished_at IS NULL ORDER BY started_at DESC LIMIT 1`

  return rows[0] ?? null
})

/** Starts a workout for a plan day. Only one workout is in progress at a time, so an open one is returned as is. */
export const startWorkout = Effect.fn("startWorkout")(function* (planDayId: number) {
  const sql = yield* sqlClient
  const user = yield* CurrentUser
  const active = yield* getActiveWorkout()

  if (active) return active.id
  const day = yield* ownedPlanDay(planDayId)

  const rows = yield* sql<{ id: number }>`
    INSERT INTO workouts (user_id, plan_day_id, name, started_at)
    VALUES (${user.id}, ${day.id}, ${day.name}, ${yield* now}) RETURNING id`

  return rows[0]!.id
})

/** Starts a workout that follows no plan day. Exercises are added to it as the session goes. */
export const startOpenWorkout = Effect.fn("startOpenWorkout")(function* () {
  const sql = yield* sqlClient
  const user = yield* CurrentUser
  const active = yield* getActiveWorkout()

  if (active) return active.id

  const rows = yield* sql<{ id: number }>`
    INSERT INTO workouts (user_id, plan_day_id, name, started_at)
    VALUES (${user.id}, NULL, 'Open workout', ${yield* now}) RETURNING id`

  return rows[0]!.id
})

const workoutSets = Effect.fn("workoutSets")(function* (workoutId: number) {
  const sql = yield* sqlClient

  return yield* sql<WorkoutSet & { exerciseName: string }>`
    SELECT s.id, s.exercise_id, e.name AS exercise_name, s.plan_exercise_id, s.set_number, s.weight, s.reps, s.rpe,
      s.duration_seconds, s.distance, s.note, s.set_type AS type
    FROM workout_sets s JOIN exercises e ON e.id = s.exercise_id
    WHERE s.workout_id = ${workoutId} ORDER BY s.set_number, s.id`
})

const previousSets = Effect.fn("previousSets")(function* (exerciseId: number, before: Workout) {
  const sql = yield* sqlClient
  const user = yield* CurrentUser

  return yield* sql<PreviousSet>`
    SELECT s.weight, s.reps, s.duration_seconds, s.distance, s.set_type AS type FROM workout_sets s
    WHERE s.exercise_id = ${exerciseId} AND ${sql.unsafe(COUNTED)} AND s.workout_id = (
      SELECT w.id FROM workouts w JOIN workout_sets s2 ON s2.workout_id = w.id
      WHERE w.user_id = ${user.id} AND w.finished_at IS NOT NULL AND w.started_at < ${before.startedAt}
        AND s2.exercise_id = ${exerciseId} AND s2.set_type != 'warmup'
      ORDER BY w.started_at DESC LIMIT 1)
    ORDER BY s.set_number, s.id`
})

const adjustmentsWhere = Effect.fn("adjustmentsWhere")(function* (filter: { workoutId?: number; limit: number }) {
  const sql = yield* sqlClient
  const user = yield* CurrentUser

  return yield* sql<Adjustment>`
    SELECT a.id, a.exercise_id, e.name AS exercise_name, a.workout_id, a.source, a.old_weight, a.new_weight,
      a.reason, a.created_at
    FROM adjustments a JOIN exercises e ON e.id = a.exercise_id
    WHERE a.user_id = ${user.id} AND (${filter.workoutId ?? null} IS NULL OR a.workout_id = ${filter.workoutId ?? null})
    ORDER BY a.created_at DESC, a.id DESC LIMIT ${filter.limit}`
})

export const listAdjustments = (limit: number) => adjustmentsWhere({ limit })

/** The exercises in a finished workout whose best set beat the best from all earlier workouts. */
const recordExerciseIds = Effect.fn("recordExerciseIds")(function* (workout: Workout) {
  const sql = yield* sqlClient
  const user = yield* CurrentUser

  // Epley estimate, the same formula as estimateOneRepMax.
  const rows = yield* sql<{ exerciseId: number; here: number | null; before: number | null }>`
    SELECT s.exercise_id,
      MAX(CASE WHEN w.id = ${workout.id}
        THEN s.weight * (1 + CASE WHEN s.reps > 1 THEN s.reps / 30.0 ELSE 0 END) END) AS here,
      MAX(CASE WHEN w.started_at < ${workout.startedAt}
        THEN s.weight * (1 + CASE WHEN s.reps > 1 THEN s.reps / 30.0 ELSE 0 END) END) AS before
    FROM workout_sets s JOIN workouts w ON w.id = s.workout_id
    WHERE w.user_id = ${user.id} AND w.finished_at IS NOT NULL AND ${sql.unsafe(COUNTED)} AND ${sql.unsafe(PERFORMED)}
      AND s.exercise_id IN (SELECT exercise_id FROM workout_sets WHERE workout_id = ${workout.id})
    GROUP BY s.exercise_id`

  return rows.flatMap((row) => (row.here !== null && row.before !== null && row.here > row.before ? [row.exerciseId] : []))
})

export const getWorkoutDetail = Effect.fn("getWorkoutDetail")(function* (workoutId: number) {
  const sql = yield* sqlClient
  const workout = yield* ownedWorkout(workoutId)
  const sets = yield* workoutSets(workout.id)

  const targets =
    workout.planDayId === null
      ? []
      : (yield* sql<PlanExerciseRow>`
          SELECT ${sql.unsafe(PLAN_EXERCISE_COLUMNS)}
          FROM plan_exercises pe JOIN exercises e ON e.id = pe.exercise_id
          WHERE pe.plan_day_id = ${workout.planDayId} ORDER BY pe.position, pe.id`).map(toPlanExercise)

  const swaps = yield* sql<{ planExerciseId: number; exerciseId: number; exerciseName: string }>`
    SELECT ws.plan_exercise_id, ws.exercise_id, e.name AS exercise_name
    FROM workout_swaps ws JOIN exercises e ON e.id = ws.exercise_id WHERE ws.workout_id = ${workout.id}`

  // A finished workout shows what was done; one in progress shows the whole prescription.
  const entries = new Map<number, { exerciseName: string; target: PlanExercise | null; swappedFrom: string | null }>()

  if (workout.finishedAt === null) {
    for (const target of targets) {
      const swap = swaps.find((item) => item.planExerciseId === target.id)

      // A stand-in keeps the sets, reps and rest of the planned exercise, but its weight is its own.
      if (swap) {
        entries.set(swap.exerciseId, {
          exerciseName: swap.exerciseName,
          target: { ...target, targetWeight: null, notes: "" },
          swappedFrom: target.exerciseName,
        })
      } else entries.set(target.exerciseId, { exerciseName: target.exerciseName, target, swappedFrom: null })
    }
  }

  if (workout.finishedAt === null) {
    const extras = yield* sql<{ exerciseId: number; exerciseName: string }>`
      SELECT x.exercise_id, e.name AS exercise_name
      FROM workout_extras x JOIN exercises e ON e.id = x.exercise_id
      WHERE x.workout_id = ${workout.id} ORDER BY x.position`

    for (const extra of extras) {
      if (!entries.has(extra.exerciseId)) {
        entries.set(extra.exerciseId, { exerciseName: extra.exerciseName, target: null, swappedFrom: null })
      }
    }
  }

  for (const set of sets) {
    if (!entries.has(set.exerciseId)) {
      entries.set(set.exerciseId, {
        exerciseName: set.exerciseName,
        target: targets.find((target) => target.exerciseId === set.exerciseId) ?? null,
        swappedFrom: null,
      })
    }
  }

  const notes = yield* sql<{ exerciseId: number; body: string }>`
    SELECT exercise_id, body FROM workout_exercise_notes WHERE workout_id = ${workout.id}`

  const exercises = yield* Effect.forEach(
    entries,
    ([exerciseId, entry]) =>
      Effect.map(previousSets(exerciseId, workout), (previous): WorkoutExercise => ({
        exerciseId,
        exerciseName: entry.exerciseName,
        target: entry.target,
        swappedFrom: entry.swappedFrom,
        note: notes.find((note) => note.exerciseId === exerciseId)?.body ?? "",
        sets: sets.flatMap((set): ReadonlyArray<WorkoutSet> =>
          set.exerciseId === exerciseId
            ? [
                {
                  id: set.id,
                  exerciseId: set.exerciseId,
                  planExerciseId: set.planExerciseId,
                  setNumber: set.setNumber,
                  weight: set.weight,
                  reps: set.reps,
                  rpe: set.rpe,
                  durationSeconds: set.durationSeconds,
                  distance: set.distance,
                  note: set.note,
                  type: set.type,
                },
              ]
            : [],
        ),
        previous,
      })),
    { concurrency: 4 },
  )

  const adjustments = yield* adjustmentsWhere({ workoutId: workout.id, limit: 50 })
  const records = workout.finishedAt === null ? [] : yield* recordExerciseIds(workout)

  // When Health recorded the session more than once (a watch, and an app copying it), the longest recording speaks for it.
  const health = yield* sql<WorkoutHealth>`
    SELECT energy_kcal, avg_heart_rate FROM health_workouts
    WHERE workout_id = ${workout.id} AND (energy_kcal IS NOT NULL OR avg_heart_rate IS NOT NULL)
    ORDER BY ended_at - started_at DESC LIMIT 1`

  return { workout, exercises, adjustments, records, health: health[0] ?? null } satisfies WorkoutDetail
})

/**
 * Logs one set and returns its id. With a client key, logging the same set again
 * returns the set already there instead of adding another.
 */
export const logSet = Effect.fn("logSet")(function* (
  workoutId: number,
  input: SetInput & { readonly exerciseId: number; readonly clientKey?: string | undefined },
) {
  const sql = yield* sqlClient
  const user = yield* CurrentUser
  const workout = yield* ownedWorkout(workoutId)
  const clientKey = input.clientKey ?? null

  if (clientKey !== null) {
    const already = yield* sql<{ id: number }>`
      SELECT id FROM workout_sets WHERE workout_id = ${workout.id} AND client_key = ${clientKey}`

    if (already[0]) return already[0].id
  }

  if (workout.finishedAt !== null) return yield* new Invalid({ reason: "This workout is already finished" })

  const exercises = yield* sql<{ id: number; name: string }>`
    SELECT id, name FROM exercises WHERE id = ${input.exerciseId} AND user_id = ${user.id}`

  const exercise = exercises[0]

  if (!exercise) return yield* new NotFound({ what: `Exercise ${input.exerciseId}` })

  if (isCardio(exercise.name) && !input.durationSeconds) {
    return yield* new Invalid({ reason: `Enter how long you did ${exercise.name} for` })
  }

  const planExercises =
    workout.planDayId === null
      ? []
      : yield* sql<{ id: number }>`
          SELECT id FROM plan_exercises
          WHERE plan_day_id = ${workout.planDayId} AND exercise_id = ${input.exerciseId} LIMIT 1`

  const rows = yield* sql<{ id: number }>`
    INSERT INTO workout_sets
      (workout_id, exercise_id, plan_exercise_id, set_number, weight, reps, rpe, duration_seconds, distance,
        note, set_type, client_key, created_at)
    VALUES (${workout.id}, ${input.exerciseId}, ${planExercises[0]?.id ?? null},
      (SELECT COALESCE(MAX(set_number), 0) + 1 FROM workout_sets
        WHERE workout_id = ${workout.id} AND exercise_id = ${input.exerciseId}),
      ${input.weight}, ${input.reps}, ${input.rpe ?? null}, ${input.durationSeconds ?? null},
      ${input.distance || null}, ${input.note?.trim() ?? ""}, ${input.type ?? "working"}, ${clientKey},
      ${yield* now})
    RETURNING id`

  return rows[0]!.id
})

/**
 * Swaps a planned exercise for another one in this workout only, such as when
 * the equipment is taken. Naming the planned exercise itself undoes the swap.
 */
export const swapExercise = Effect.fn("swapExercise")(function* (
  workoutId: number,
  planExerciseId: number,
  exerciseName: string,
) {
  const sql = yield* sqlClient
  const workout = yield* ownedWorkout(workoutId)

  if (workout.finishedAt !== null) return yield* new Invalid({ reason: "This workout is already finished" })

  const planned = yield* sql<{ id: number; exerciseId: number; muscleGroup: string }>`
    SELECT pe.id, pe.exercise_id, e.muscle_group
    FROM plan_exercises pe JOIN exercises e ON e.id = pe.exercise_id
    WHERE pe.plan_day_id = ${workout.planDayId}`

  const original = planned.find((item) => item.id === planExerciseId)

  if (!original) return yield* new NotFound({ what: "That exercise in this workout" })

  const current = yield* sql<{ exerciseId: number }>`
    SELECT exercise_id FROM workout_swaps WHERE workout_id = ${workout.id} AND plan_exercise_id = ${original.id}`

  const logged = yield* sql<{ id: number }>`
    SELECT id FROM workout_sets
    WHERE workout_id = ${workout.id} AND exercise_id = ${current[0]?.exerciseId ?? original.exerciseId} LIMIT 1`

  if (logged[0]) return yield* new Invalid({ reason: "Remove the sets you logged for it before swapping" })

  const outgoingId = current[0]?.exerciseId ?? original.exerciseId
  const replacementId = yield* exerciseIdFor(exerciseName, original.muscleGroup)

  // A note on the exercise going out would stay hidden and come back if it returned, so it goes with it.
  if (replacementId !== outgoingId) {
    yield* sql`DELETE FROM workout_exercise_notes WHERE workout_id = ${workout.id} AND exercise_id = ${outgoingId}`
  }

  if (replacementId === original.exerciseId) {
    yield* sql`DELETE FROM workout_swaps WHERE workout_id = ${workout.id} AND plan_exercise_id = ${original.id}`

    return
  }

  if (planned.some((item) => item.exerciseId === replacementId)) {
    return yield* new Invalid({ reason: `${exerciseName} is already in this workout` })
  }

  const taken = yield* sql<{ planExerciseId: number }>`
    SELECT plan_exercise_id FROM workout_swaps
    WHERE workout_id = ${workout.id} AND exercise_id = ${replacementId} AND plan_exercise_id != ${original.id}`

  if (taken[0]) return yield* new Invalid({ reason: `${exerciseName} is already in this workout` })

  yield* sql`
    INSERT INTO workout_swaps (workout_id, plan_exercise_id, exercise_id)
    VALUES (${workout.id}, ${original.id}, ${replacementId})
    ON CONFLICT (workout_id, plan_exercise_id) DO UPDATE SET exercise_id = excluded.exercise_id`
})

/** Adds an exercise to a workout in progress, on top of whatever the plan prescribes. */
export const addWorkoutExercise = Effect.fn("addWorkoutExercise")(function* (workoutId: number, exerciseName: string) {
  const sql = yield* sqlClient
  const detail = yield* getWorkoutDetail(workoutId)

  if (detail.workout.finishedAt !== null) return yield* new Invalid({ reason: "This workout is already finished" })

  const exerciseId = yield* exerciseIdFor(exerciseName, "")

  if (detail.exercises.some((exercise) => exercise.exerciseId === exerciseId)) {
    return yield* new Invalid({ reason: `${exerciseName} is already in this workout` })
  }

  yield* sql`
    INSERT INTO workout_extras (workout_id, exercise_id, position)
    VALUES (${workoutId}, ${exerciseId},
      (SELECT COALESCE(MAX(position), -1) + 1 FROM workout_extras WHERE workout_id = ${workoutId}))
    ON CONFLICT (workout_id, exercise_id) DO NOTHING`
})

/** Takes an added exercise back out of a workout. Only allowed while it has no sets. */
export const removeWorkoutExercise = Effect.fn("removeWorkoutExercise")(function* (
  workoutId: number,
  exerciseId: number,
) {
  const sql = yield* sqlClient
  const workout = yield* ownedWorkout(workoutId)

  const logged = yield* sql<{ id: number }>`
    SELECT id FROM workout_sets WHERE workout_id = ${workout.id} AND exercise_id = ${exerciseId} LIMIT 1`

  if (logged[0]) return yield* new Invalid({ reason: "Remove its sets first" })

  yield* sql`DELETE FROM workout_extras WHERE workout_id = ${workout.id} AND exercise_id = ${exerciseId}`
  yield* sql`DELETE FROM workout_exercise_notes WHERE workout_id = ${workout.id} AND exercise_id = ${exerciseId}`
})

const ownedSet = Effect.fn("ownedSet")(function* (setId: number) {
  const sql = yield* sqlClient
  const user = yield* CurrentUser

  const rows = yield* sql<{ id: number; finishedAt: number | null }>`
    SELECT s.id, w.finished_at FROM workout_sets s JOIN workouts w ON w.id = s.workout_id
    WHERE s.id = ${setId} AND w.user_id = ${user.id}`

  const row = rows[0] ?? (yield* new NotFound({ what: `Set ${setId}` }))

  if (row.finishedAt !== null) return yield* new Invalid({ reason: "This workout is already finished" })

  return row
})

export const updateSet = Effect.fn("updateSet")(function* (setId: number, input: SetInput) {
  const sql = yield* sqlClient
  const set = yield* ownedSet(setId)
  yield* sql`UPDATE workout_sets SET weight = ${input.weight}, reps = ${input.reps}, rpe = ${input.rpe ?? null},
    duration_seconds = ${input.durationSeconds ?? null}, distance = ${input.distance || null},
    note = ${input.note?.trim() ?? ""}, set_type = COALESCE(${input.type ?? null}, set_type)
    WHERE id = ${set.id}`
})

/** Writes the note on one exercise in a workout, finished or not. An empty note removes it. */
export const setExerciseNote = Effect.fn("setExerciseNote")(function* (workoutId: number, exerciseId: number, note: string) {
  const sql = yield* sqlClient
  const detail = yield* getWorkoutDetail(workoutId)
  const workout = detail.workout
  const body = note.trim()

  // Only an exercise the workout shows: planned, swapped in, added, or with sets logged.
  if (!detail.exercises.some((exercise) => exercise.exerciseId === exerciseId)) {
    return yield* new NotFound({ what: "That exercise in this workout" })
  }

  if (body === "") {
    yield* sql`DELETE FROM workout_exercise_notes WHERE workout_id = ${workout.id} AND exercise_id = ${exerciseId}`

    return
  }

  yield* sql`
    INSERT INTO workout_exercise_notes (workout_id, exercise_id, body) VALUES (${workout.id}, ${exerciseId}, ${body})
    ON CONFLICT (workout_id, exercise_id) DO UPDATE SET body = excluded.body`
})

export const deleteSet = Effect.fn("deleteSet")(function* (setId: number) {
  const sql = yield* sqlClient
  const set = yield* ownedSet(setId)
  yield* sql`DELETE FROM workout_sets WHERE id = ${set.id}`
})

export const discardWorkout = Effect.fn("discardWorkout")(function* (workoutId: number) {
  const sql = yield* sqlClient
  const workout = yield* ownedWorkout(workoutId)
  yield* atomically([
    sql`DELETE FROM workout_sets WHERE workout_id = ${workout.id}`,
    sql`DELETE FROM workout_swaps WHERE workout_id = ${workout.id}`,
    sql`DELETE FROM workout_extras WHERE workout_id = ${workout.id}`,
    sql`DELETE FROM workout_exercise_notes WHERE workout_id = ${workout.id}`,
    sql`DELETE FROM workouts WHERE id = ${workout.id}`,
  ])
})

/**
 * Finishes a workout and runs the built-in progression rules over each
 * prescribed exercise. Returns the weight changes it made.
 *
 * Everything is worked out first and written as one, so a failure part of the way leaves the
 * workout in progress and a retry makes every change. Each write asks that the workout is still
 * in progress, and marking it finished comes last, so of two finishes at once only one writes.
 */
export const finishWorkout = Effect.fn("finishWorkout")(function* (workoutId: number) {
  const sql = yield* sqlClient
  const user = yield* CurrentUser
  const detail = yield* getWorkoutDetail(workoutId)

  if (detail.workout.finishedAt !== null) return { discarded: false, adjustments: detail.adjustments }

  if (detail.exercises.every((exercise) => exercise.sets.length === 0)) {
    yield* discardWorkout(workoutId)

    const none: ReadonlyArray<Adjustment> = []

    return { discarded: true, adjustments: none }
  }

  const finishedAt = yield* now
  const unfinished = sql`EXISTS (SELECT 1 FROM workouts WHERE id = ${workoutId} AND finished_at IS NULL)`

  const writes = [
    // A workout an Apple Watch recorded during this one, brought in before this one was finished.
    sql`UPDATE health_workouts SET workout_id = ${workoutId}
      WHERE user_id = ${user.id} AND workout_id IS NULL
        AND started_at < ${finishedAt} AND ended_at > ${detail.workout.startedAt} AND ${unfinished}`,
  ]

  for (const exercise of detail.exercises) {
    const target = exercise.target

    // A stand-in says nothing about the planned exercise, so its target is left alone.
    // Cardio has no weight to move.
    if (!target || !target.autoProgress || exercise.swappedFrom !== null || isCardio(exercise.exerciseName)) continue
    const decision = evaluateProgression(target, exercise.sets, user.unit)

    if (decision.kind === "none") continue

    if (decision.kind === "hold") {
      if (decision.missStreak !== target.missStreak) {
        writes.push(sql`UPDATE plan_exercises SET miss_streak = ${decision.missStreak} WHERE id = ${target.id} AND ${unfinished}`)
      }

      continue
    }

    writes.push(
      sql`UPDATE plan_exercises SET target_weight = ${decision.newWeight}, miss_streak = ${decision.missStreak}
        WHERE id = ${target.id} AND ${unfinished}`,
      sql`INSERT INTO adjustments (user_id, exercise_id, workout_id, source, old_weight, new_weight, reason, created_at)
        SELECT ${user.id}, ${exercise.exerciseId}, ${workoutId}, ${"rule"}, ${target.targetWeight},
          ${decision.newWeight}, ${decision.reason}, ${finishedAt}
        WHERE ${unfinished}`,
    )
  }

  yield* atomically([...writes, sql`UPDATE workouts SET finished_at = ${finishedAt} WHERE id = ${workoutId} AND finished_at IS NULL`])

  return { discarded: false, adjustments: yield* adjustmentsWhere({ workoutId, limit: 50 }) }
})

/** The totals of every finished workout, which a list of the latest ones can't add up to. */
export const getWorkoutTotals = Effect.fn("getWorkoutTotals")(function* () {
  const sql = yield* sqlClient
  const user = yield* CurrentUser

  const [totals] = yield* sql<WorkoutTotals>`
    SELECT COUNT(DISTINCT w.id) AS workouts, COUNT(s.id) AS sets, COALESCE(SUM(s.weight * s.reps), 0) AS volume
    FROM workouts w LEFT JOIN workout_sets s ON s.workout_id = w.id AND ${sql.unsafe(COUNTED)}
    WHERE w.user_id = ${user.id} AND w.finished_at IS NOT NULL`

  return totals ?? { workouts: 0, sets: 0, volume: 0 }
})

export const listWorkouts = Effect.fn("listWorkouts")(function* (limit: number) {
  const sql = yield* sqlClient
  const user = yield* CurrentUser

  return yield* sql<WorkoutSummary>`
    SELECT w.id, w.plan_day_id, w.name, w.started_at, w.finished_at, w.notes,
      COUNT(s.id) AS set_count, COALESCE(SUM(s.weight * s.reps), 0) AS volume
    FROM workouts w LEFT JOIN workout_sets s ON s.workout_id = w.id AND ${sql.unsafe(COUNTED)}
    WHERE w.user_id = ${user.id} AND w.finished_at IS NOT NULL
    GROUP BY w.id ORDER BY w.started_at DESC LIMIT ${limit}`
})

export interface ActivityEntry {
  readonly startedAt: number
  readonly volume: number
  readonly kind: WorkoutKind
}

/** A column with the names of a workout's exercises packed into one text, for kindFromPackedNames. */
const EXERCISE_NAMES = `(SELECT GROUP_CONCAT(e.name, '${EXERCISE_NAME_SEPARATOR}') FROM workout_sets ks
  JOIN exercises e ON e.id = ks.exercise_id WHERE ks.workout_id = w.id) AS exercise_names`

/**
 * When each finished workout happened, oldest first: all of them, so a long streak is counted in full.
 * Volume is only added up for the last eight days, which covers this week in any time zone, because
 * that is the only volume shown. Older workouts carry 0, so this stays cheap however long the history.
 */
export const listActivity = Effect.fn("listActivity")(function* () {
  const sql = yield* sqlClient
  const user = yield* CurrentUser
  const recent = (yield* now) - 8 * 86_400_000

  const rows = yield* sql<Omit<ActivityEntry, "kind"> & { readonly exerciseNames: string | null }>`
    SELECT w.started_at, COALESCE(SUM(s.weight * s.reps), 0) AS volume, ${sql.unsafe(EXERCISE_NAMES)}
    FROM workouts w LEFT JOIN workout_sets s ON s.workout_id = w.id AND w.started_at >= ${recent} AND ${sql.unsafe(COUNTED)}
    WHERE w.user_id = ${user.id} AND w.finished_at IS NOT NULL
    GROUP BY w.id ORDER BY w.started_at`

  return rows.map(({ exerciseNames, ...row }): ActivityEntry => ({ ...row, kind: kindFromPackedNames(exerciseNames) }))
})

export interface CalendarWorkout {
  readonly id: number
  readonly name: string
  readonly startedAt: number
  /** Whether it was a walk, which only counts toward a goal for walks or for anything. */
  readonly kind: WorkoutKind
}

/** Every finished workout, oldest first, with just what a calendar needs to mark and open it. */
export const listCalendar = Effect.fn("listCalendar")(function* () {
  const sql = yield* sqlClient
  const user = yield* CurrentUser

  const rows = yield* sql<Omit<CalendarWorkout, "kind"> & { readonly exerciseNames: string | null }>`
    SELECT w.id, w.name, w.started_at, ${sql.unsafe(EXERCISE_NAMES)} FROM workouts w
    WHERE w.user_id = ${user.id} AND w.finished_at IS NOT NULL
    ORDER BY w.started_at`

  return rows.map(({ exerciseNames, ...row }): CalendarWorkout => ({ ...row, kind: kindFromPackedNames(exerciseNames) }))
})

export interface HistoryWorkout {
  readonly id: number
  readonly name: string
  readonly date: string
  readonly durationMinutes: number | null
  readonly notes: string
  readonly exercises: ReadonlyArray<{
    readonly exercise: string
    /** What the user wrote on the exercise during the workout, when they wrote something. */
    readonly note?: string
    readonly sets: ReadonlyArray<HistorySet>
  }>
}

/** A set as the coach reads it. `note` is there only when the user wrote one, and `type` only when it is not a working set. */
type HistorySet = Pick<WorkoutSet, "weight" | "reps" | "rpe" | "durationSeconds" | "distance"> & {
  readonly note?: string
  readonly type?: SetType
}

/** Finished workouts with every set, newest first. This is what the AI coach reads. */
export const getHistory = Effect.fn("getHistory")(function* (options: {
  readonly since: number
  readonly exercise?: string
  readonly limit: number
}) {
  const sql = yield* sqlClient
  const user = yield* CurrentUser
  const exercise = options.exercise?.trim() || null

  const rows = yield* sql<{
    id: number
    name: string
    startedAt: number
    finishedAt: number
    notes: string
    exerciseName: string
    /** Null on the row for an exercise that has a note but no sets, such as one skipped with a reason. */
    setId: number | null
    weight: number
    reps: number
    rpe: number | null
    durationSeconds: number | null
    distance: number | null
    note: string
    type: SetType
    exerciseNote: string | null
  }>`
    SELECT * FROM (
      SELECT w.id, w.name, w.started_at, w.finished_at, w.notes, e.name AS exercise_name, s.id AS set_id, s.weight,
        s.reps, s.rpe, s.duration_seconds, s.distance, s.note, s.set_type AS type, n.body AS exercise_note
      FROM workouts w
      JOIN workout_sets s ON s.workout_id = w.id
      JOIN exercises e ON e.id = s.exercise_id
      LEFT JOIN workout_exercise_notes n ON n.workout_id = w.id AND n.exercise_id = s.exercise_id
      WHERE w.user_id = ${user.id} AND w.finished_at IS NOT NULL AND w.started_at >= ${options.since}
        AND (${exercise} IS NULL OR e.name = ${exercise})
      UNION ALL
      SELECT w.id, w.name, w.started_at, w.finished_at, w.notes, e.name, NULL, 0, 0, NULL, NULL, NULL, '', 'working', n.body
      FROM workouts w
      JOIN workout_exercise_notes n ON n.workout_id = w.id
      JOIN exercises e ON e.id = n.exercise_id
      WHERE w.user_id = ${user.id} AND w.finished_at IS NOT NULL AND w.started_at >= ${options.since}
        AND (${exercise} IS NULL OR e.name = ${exercise})
        AND NOT EXISTS (SELECT 1 FROM workout_sets s WHERE s.workout_id = w.id AND s.exercise_id = n.exercise_id)
    )
    ORDER BY started_at DESC, set_id IS NULL, set_id`

  type MutableEntry = { exercise: string; note?: string; sets: Array<HistorySet> }

  type Mutable<T> = { -readonly [K in keyof T]: T[K] }

  const workouts = new Map<number, Omit<HistoryWorkout, "exercises"> & { exercises: Array<MutableEntry> }>()

  for (const row of rows) {
    let workout = workouts.get(row.id)

    if (!workout) {
      if (workouts.size >= options.limit) continue
      workout = {
        id: row.id,
        name: row.name,
        date: new Date(row.startedAt).toISOString(),
        durationMinutes: Math.round((row.finishedAt - row.startedAt) / 60000),
        notes: row.notes,
        exercises: [],
      }
      workouts.set(row.id, workout)
    }

    let entry = workout.exercises.find((item) => item.exercise === row.exerciseName)

    if (!entry) {
      entry = { exercise: row.exerciseName, sets: [] }

      if (row.exerciseNote) entry.note = row.exerciseNote

      workout.exercises.push(entry)
    }

    if (row.setId === null) continue

    const set: Mutable<HistorySet> = {
      weight: row.weight,
      reps: row.reps,
      rpe: row.rpe,
      durationSeconds: row.durationSeconds,
      distance: row.distance,
    }

    if (row.type !== "working") set.type = row.type

    if (row.note !== "") set.note = row.note

    entry.sets.push(set)
  }

  return [...workouts.values()] satisfies ReadonlyArray<HistoryWorkout>
})

export interface ProgressPoint {
  readonly workoutId: number
  readonly date: number
  readonly topWeight: number
  readonly topReps: number
  readonly estimatedOneRepMax: number
  readonly volume: number
  readonly sets: number
  /** Totals for the session. Zero for anything that is not cardio. */
  readonly durationSeconds: number
  readonly distance: number
}

const progressPoints = Effect.fn("progressPoints")(function* (exerciseId: number, limit: number) {
  const sql = yield* sqlClient
  const user = yield* CurrentUser

  const rows = yield* sql<{
    workoutId: number
    startedAt: number
    weight: number
    reps: number
    durationSeconds: number | null
    distance: number | null
  }>`
    SELECT w.id AS workout_id, w.started_at, s.weight, s.reps, s.duration_seconds, s.distance
    FROM workout_sets s JOIN workouts w ON w.id = s.workout_id
    WHERE w.user_id = ${user.id} AND w.finished_at IS NOT NULL AND s.exercise_id = ${exerciseId}
      AND ${sql.unsafe(COUNTED)} AND ${sql.unsafe(PERFORMED)}
    ORDER BY w.started_at, s.id`

  const points = new Map<number, ProgressPoint>()

  for (const row of rows) {
    const current = points.get(row.workoutId)
    const better = !current || row.weight > current.topWeight || (row.weight === current.topWeight && row.reps > current.topReps)
    points.set(row.workoutId, {
      workoutId: row.workoutId,
      date: row.startedAt,
      topWeight: better ? row.weight : current.topWeight,
      topReps: better ? row.reps : current.topReps,
      estimatedOneRepMax: Math.max(current?.estimatedOneRepMax ?? 0, estimateOneRepMax(row.weight, row.reps)),
      volume: (current?.volume ?? 0) + row.weight * row.reps,
      sets: (current?.sets ?? 0) + 1,
      durationSeconds: (current?.durationSeconds ?? 0) + (row.durationSeconds ?? 0),
      distance: (current?.distance ?? 0) + (row.distance ?? 0),
    })
  }

  return [...points.values()].slice(-limit)
})

export const getExerciseProgress = Effect.fn("getExerciseProgress")(function* (
  exercise: { readonly id: number } | { readonly name: string },
  limit: number,
) {
  const sql = yield* sqlClient
  const user = yield* CurrentUser

  const rows =
    "id" in exercise
      ? yield* sql<{ id: number; name: string }>`
          SELECT id, name FROM exercises WHERE id = ${exercise.id} AND user_id = ${user.id}`
      : yield* sql<{ id: number; name: string }>`
          SELECT id, name FROM exercises WHERE name = ${exercise.name.trim()} AND user_id = ${user.id}`

  const found = rows[0] ?? (yield* new NotFound({ what: "Exercise" }))

  return { exercise: found, points: yield* progressPoints(found.id, limit) }
})

/** The progress for an exercise by name. An exercise the user has never planned or logged has none, which is not an error. */
export const getProgressByName = Effect.fn("getProgressByName")(function* (name: string, limit: number) {
  const sql = yield* sqlClient
  const user = yield* CurrentUser

  const rows = yield* sql<{ id: number; name: string }>`
    SELECT id, name FROM exercises WHERE name = ${name.trim()} AND user_id = ${user.id}`

  const found = rows[0]
  const points: ReadonlyArray<ProgressPoint> = found ? yield* progressPoints(found.id, limit) : []

  return { exercise: found ?? null, points }
})

/** Records a workout that already happened (told to the AI coach rather than logged in the app), with all its sets or not at all. */
export const logPastWorkout = Effect.fn("logPastWorkout")(function* (input: {
  readonly name: string
  readonly date?: string
  readonly notes?: string
  readonly exercises: ReadonlyArray<{ readonly exercise: string; readonly sets: ReadonlyArray<SetInput> }>
}) {
  const sql = yield* sqlClient
  const user = yield* CurrentUser
  const current = yield* now
  const startedAt = input.date ? Date.parse(input.date) : current

  if (Number.isNaN(startedAt)) return yield* new Invalid({ reason: `"${input.date}" is not a date` })

  if (startedAt > current + 86_400_000) return yield* new Invalid({ reason: "The workout date is in the future" })

  const writes = [
    sql<{ id: number }>`
      INSERT INTO workouts (user_id, plan_day_id, name, started_at, finished_at, notes)
      VALUES (${user.id}, ${null}, ${input.name}, ${startedAt}, ${startedAt}, ${input.notes ?? ""}) RETURNING id`,
  ]

  for (const entry of input.exercises) {
    const exerciseId = yield* ensureExercise(entry.exercise)

    for (const [index, set] of entry.sets.entries()) {
      // Written together with the workout, whose id is the highest there is.
      writes.push(sql`
        INSERT INTO workout_sets
          (workout_id, exercise_id, set_number, weight, reps, rpe, duration_seconds, distance, note, set_type,
            created_at)
        VALUES ((SELECT MAX(id) FROM workouts WHERE user_id = ${user.id}), ${exerciseId}, ${index + 1},
          ${set.weight}, ${set.reps}, ${set.rpe ?? null}, ${set.durationSeconds ?? null}, ${set.distance || null},
          ${set.note?.trim() ?? ""}, ${set.type ?? "working"}, ${startedAt})`)
    }
  }

  const [workouts] = yield* atomically(writes)

  return workouts![0]!.id
})

// ---------------------------------------------------------------- coach notes

export const addCoachNote = Effect.fn("addCoachNote")(function* (body: string) {
  const sql = yield* sqlClient
  const user = yield* CurrentUser
  yield* sql`INSERT INTO coach_notes (user_id, body, created_at) VALUES (${user.id}, ${body}, ${yield* now})`
})

export const listCoachNotes = Effect.fn("listCoachNotes")(function* (limit: number) {
  const sql = yield* sqlClient
  const user = yield* CurrentUser

  return yield* sql<CoachNote>`
    SELECT id, body, created_at FROM coach_notes WHERE user_id = ${user.id} ORDER BY created_at DESC, id DESC LIMIT ${limit}`
})

export const deleteCoachNote = Effect.fn("deleteCoachNote")(function* (noteId: number) {
  const sql = yield* sqlClient
  const user = yield* CurrentUser
  yield* sql`DELETE FROM coach_notes WHERE id = ${noteId} AND user_id = ${user.id}`
})

// ---------------------------------------------------------------- today

// ---------------------------------------------------------------- body

export interface Measurement {
  readonly id: number
  readonly kind: MeasurementKind
  readonly value: number
  readonly measuredAt: number
}

export const logMeasurement = Effect.fn("logMeasurement")(function* (input: MeasurementInput, measuredAt?: number) {
  const sql = yield* sqlClient
  const user = yield* CurrentUser

  yield* sql`
    INSERT INTO body_measurements (user_id, kind, value, measured_at)
    VALUES (${user.id}, ${input.kind}, ${input.value}, ${measuredAt ?? (yield* now)})`
})

/** Body measurements, newest first. */
export const listMeasurements = Effect.fn("listMeasurements")(function* (limit: number) {
  const sql = yield* sqlClient
  const user = yield* CurrentUser

  return yield* sql<Measurement>`
    SELECT id, kind, value, measured_at FROM body_measurements
    WHERE user_id = ${user.id} ORDER BY measured_at DESC, id DESC LIMIT ${limit}`
})

export const deleteMeasurement = Effect.fn("deleteMeasurement")(function* (measurementId: number) {
  const sql = yield* sqlClient
  const user = yield* CurrentUser

  yield* sql`DELETE FROM body_measurements WHERE id = ${measurementId} AND user_id = ${user.id}`
})

/** The plan day that follows the most recently finished one, wrapping round. */
export const nextPlanDayId = (plan: Plan | null, lastPlanDayId: number | null): number | null => {
  if (!plan || plan.days.length === 0) return null
  const index = plan.days.findIndex((day) => day.id === lastPlanDayId)

  return plan.days[(index + 1) % plan.days.length]!.id
}

/** The plan day of the last finished workout that followed one. Walks from Health, open workouts and ones the coach logged follow none. */
const lastPlanDayId = Effect.fn("lastPlanDayId")(function* () {
  const sql = yield* sqlClient
  const user = yield* CurrentUser

  const rows = yield* sql<{ planDayId: number }>`
    SELECT plan_day_id FROM workouts
    WHERE user_id = ${user.id} AND finished_at IS NOT NULL AND plan_day_id IS NOT NULL
    ORDER BY started_at DESC, id DESC LIMIT 1`

  return rows[0]?.planDayId ?? null
})

export const getToday = Effect.fn("getToday")(function* () {
  const plan = yield* getActivePlan()
  const activeWorkout = yield* getActiveWorkout()
  const recent = yield* listWorkouts(5)

  return {
    plan,
    activeWorkout,
    nextDayId: nextPlanDayId(plan, yield* lastPlanDayId()),
    recentWorkouts: recent,
    notes: yield* listCoachNotes(3),
    adjustments: yield* listAdjustments(6),
  }
})
