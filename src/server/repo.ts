import { Clock, Context, Effect, Option, Schema } from "effect"
import { effect } from "reylo/effect"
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
import { atomically, type Bound } from "./atomically"
import adjustmentAdd from "./sql/adjustments/add.sql"
import adjustmentAddByRule from "./sql/adjustments/add_by_rule.sql"
import adjustmentList from "./sql/adjustments/list.sql"
import userUpdate from "./sql/auth/user_update.sql"
import coachNoteAdd from "./sql/coach_notes/add.sql"
import coachNoteDelete from "./sql/coach_notes/delete.sql"
import coachNoteList from "./sql/coach_notes/list.sql"
import exerciseById from "./sql/exercises/by_id.sql"
import exerciseByName from "./sql/exercises/by_name.sql"
import exerciseEnsure from "./sql/exercises/ensure.sql"
import exerciseList from "./sql/exercises/list.sql"
import healthWorkoutsLink from "./sql/health/workouts_link.sql"
import measurementAdd from "./sql/measurements/add.sql"
import measurementDelete from "./sql/measurements/delete.sql"
import measurementList from "./sql/measurements/list.sql"
import planActive from "./sql/plans/active.sql"
import planAdd from "./sql/plans/add.sql"
import planArchiveActive from "./sql/plans/archive_active.sql"
import planDayAdd from "./sql/plans/day_add.sql"
import planDayAddToNewest from "./sql/plans/day_add_to_newest.sql"
import planDayDelete from "./sql/plans/day_delete.sql"
import planDayExercisesDelete from "./sql/plans/day_exercises_delete.sql"
import planDayMove from "./sql/plans/day_move.sql"
import planDayOrder from "./sql/plans/day_order.sql"
import planDayOwned from "./sql/plans/day_owned.sql"
import planDays from "./sql/plans/days.sql"
import planExerciseAdd from "./sql/plans/exercise_add.sql"
import planExerciseAddToNewest from "./sql/plans/exercise_add_to_newest.sql"
import planExerciseDelete from "./sql/plans/exercise_delete.sql"
import planExerciseNextPosition from "./sql/plans/exercise_next_position.sql"
import planExerciseOwned from "./sql/plans/exercise_owned.sql"
import planExercisePlace from "./sql/plans/exercise_place.sql"
import planExerciseProgress from "./sql/plans/exercise_progress.sql"
import planExerciseSetMissStreak from "./sql/plans/exercise_set_miss_streak.sql"
import planExerciseUpdate from "./sql/plans/exercise_update.sql"
import planExercises from "./sql/plans/exercises.sql"
import planExercisesOfDay from "./sql/plans/exercises_of_day.sql"
import workoutActive from "./sql/workouts/active.sql"
import workoutActivity from "./sql/workouts/activity.sql"
import workoutAddPast from "./sql/workouts/add_past.sql"
import workoutCalendar from "./sql/workouts/calendar.sql"
import workoutDelete from "./sql/workouts/delete.sql"
import workoutExtraAdd from "./sql/workouts/extra_add.sql"
import workoutExtraDelete from "./sql/workouts/extra_delete.sql"
import workoutExtras from "./sql/workouts/extras.sql"
import workoutExtrasDelete from "./sql/workouts/extras_delete.sql"
import workoutFinish from "./sql/workouts/finish.sql"
import workoutHealth from "./sql/workouts/health.sql"
import workoutHistory from "./sql/workouts/history.sql"
import workoutLastPlanDay from "./sql/workouts/last_plan_day.sql"
import workoutList from "./sql/workouts/list.sql"
import workoutNoteDelete from "./sql/workouts/note_delete.sql"
import workoutNoteSave from "./sql/workouts/note_save.sql"
import workoutNotes from "./sql/workouts/notes.sql"
import workoutNotesDelete from "./sql/workouts/notes_delete.sql"
import workoutOwned from "./sql/workouts/owned.sql"
import workoutPlanExerciseFor from "./sql/workouts/plan_exercise_for.sql"
import workoutProgress from "./sql/workouts/progress.sql"
import workoutRecords from "./sql/workouts/records.sql"
import workoutSetAdd from "./sql/workouts/set_add.sql"
import workoutSetAddPast from "./sql/workouts/set_add_past.sql"
import workoutSetByClientKey from "./sql/workouts/set_by_client_key.sql"
import workoutSetDelete from "./sql/workouts/set_delete.sql"
import workoutSetOfExercise from "./sql/workouts/set_of_exercise.sql"
import workoutSetOwned from "./sql/workouts/set_owned.sql"
import workoutSetUpdate from "./sql/workouts/set_update.sql"
import workoutSets from "./sql/workouts/sets.sql"
import workoutSetsDelete from "./sql/workouts/sets_delete.sql"
import workoutSetsPrevious from "./sql/workouts/sets_previous.sql"
import workoutStart from "./sql/workouts/start.sql"
import workoutSwapCurrent from "./sql/workouts/swap_current.sql"
import workoutSwapDelete from "./sql/workouts/swap_delete.sql"
import workoutSwapSave from "./sql/workouts/swap_save.sql"
import workoutSwapTaken from "./sql/workouts/swap_taken.sql"
import workoutSwappable from "./sql/workouts/swappable.sql"
import workoutSwaps from "./sql/workouts/swaps.sql"
import workoutSwapsDelete from "./sql/workouts/swaps_delete.sql"
import workoutTotals from "./sql/workouts/totals.sql"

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

const now = Clock.currentTimeMillis
const defaultIncrement = (unit: Unit) => (unit === "kg" ? 2.5 : 5)

const toPlanExercise = (row: PlanExercise): PlanExercise => ({
  ...row,
  muscleGroup: muscleGroupFor(row.exerciseName, row.muscleGroup),
})

/** A row with a workout_sets.set_type, which the database knows only as text. */
const withSetType = <Row extends { readonly type: string }>(row: Row) => ({
  ...row,
  // SAFETY: every set is written with a type from SetInput's schema or the column's default, "working".
  type: row.type as SetType,
})

const checkSupersetLinks = (exercises: ReadonlyArray<ExercisePrescription>) =>
  exercises[0]?.supersetWithPrevious
    ? Effect.fail(new Invalid({ reason: `${exercises[0].exercise} comes first on its day, so there is no exercise before it to superset with` }))
    : Effect.void

const checkRepRange = (repMin: number, repMax: number) =>
  repMin > repMax
    ? Effect.fail(new Invalid({ reason: `Rep range ${repMin}-${repMax} is upside down` }))
    : Effect.void

// ---------------------------------------------------------------- profile

export const updateProfile = Effect.fn("updateProfile")(function* (patch: ProfilePatch) {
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

  yield* effect(userUpdate, {
    id: user.id,
    displayName: next.displayName,
    unit: next.unit,
    goal: next.goal,
    trainingContext: next.trainingContext,
    calorieTarget: next.calorieTarget,
    proteinTarget: next.proteinTarget,
    streakGoals: goals,
  })

  return { ...user, ...next } satisfies User
})

// ---------------------------------------------------------------- exercises

/**
 * The user's row for an exercise, created if it is new. A name the library knows is stored
 * with the library's spelling and muscle group, whatever was typed.
 */
export const ensureExercise = Effect.fn("ensureExercise")(function* (name: string, muscleGroup = "") {
  const user = yield* CurrentUser
  const entry = catalogByName(name)
  const group = entry?.primary[0] ?? muscleGroup

  const { id } = yield* effect(exerciseEnsure, { userId: user.id, name: entry?.name ?? name, muscleGroup: group })

  return id
})

/** Finds an exercise by name, creating it if it is new. An existing exercise keeps its own muscle group. */
const exerciseIdFor = Effect.fn("exerciseIdFor")(function* (name: string, muscleGroupIfNew: string) {
  const user = yield* CurrentUser

  const known = yield* effect(exerciseByName, { userId: user.id, name })

  return known?.id ?? (yield* ensureExercise(name, muscleGroupIfNew))
})

export const listExercises = Effect.fn("listExercises")(function* () {
  const user = yield* CurrentUser

  const rows = yield* effect(exerciseList, { userId: user.id })

  return rows.map((row): KnownExercise => ({ ...row, muscleGroup: muscleGroupFor(row.name, row.muscleGroup) }))
})

// ---------------------------------------------------------------- plans

export const getActivePlan = Effect.fn("getActivePlan")(function* () {
  const user = yield* CurrentUser

  const plan = yield* effect(planActive, { userId: user.id })

  if (!plan) return null

  const days = yield* effect(planDays, { planId: plan.id })
  const exercises = yield* effect(planExercises, { planId: plan.id })

  return {
    ...plan,
    days: days.map((day) => ({
      ...day,
      exercises: exercises.filter((row) => row.planDayId === day.id).map(toPlanExercise),
    })),
  } satisfies Plan
})

/** An exercise as a plan day keeps it, for a query that adds it to the day. Makes the exercise if it is new. */
const newPlanExercise = Effect.fn("newPlanExercise")(function* (
  position: number,
  input: ExercisePrescription,
  superset: SupersetGroup = null,
) {
  const user = yield* CurrentUser
  yield* checkRepRange(input.repMin, input.repMax)
  const exerciseId = yield* ensureExercise(input.exercise, input.muscleGroup ?? "")

  return {
    exerciseId,
    position,
    sets: input.sets,
    repMin: input.repMin,
    repMax: input.repMax,
    targetWeight: input.targetWeight ?? null,
    increment: input.increment ?? defaultIncrement(user.unit),
    restSeconds: input.restSeconds ?? 120,
    notes: input.notes ?? "",
    autoProgress: input.autoProgress === false || isCardio(input.exercise) ? 0 : 1,
    superset,
  }
})

/**
 * Creates a plan and makes it the active one. The previous active plan is archived, not deleted.
 * It is all one write, so a failure leaves the previous plan active and no part of the new one.
 */
export const createPlan = Effect.fn("createPlan")(function* (input: PlanInput, source: "user" | "ai") {
  const user = yield* CurrentUser

  for (const day of input.days) {
    for (const exercise of day.exercises) yield* checkRepRange(exercise.repMin, exercise.repMax)

    yield* checkSupersetLinks(day.exercises)
  }

  // Queries written together cannot pass ids on, so each finds its parent: a new row has the highest id.
  const writes: Array<Bound> = [
    planArchiveActive.bindParams({ userId: user.id }),
    planAdd.bindParams({ userId: user.id, name: input.name, description: input.description ?? "", source, createdAt: yield* now }),
  ]

  for (const [dayPosition, day] of input.days.entries()) {
    writes.push(planDayAddToNewest.bindParams({ userId: user.id, position: dayPosition, name: day.name }))

    const supersets = supersetsFromLinks(day.exercises.map((exercise) => exercise.supersetWithPrevious === true))

    for (const [index, exercise] of day.exercises.entries()) {
      const added = yield* newPlanExercise(index, exercise, supersets[index])

      writes.push(planExerciseAddToNewest.bindParams({ userId: user.id, dayPosition, ...added }))
    }
  }

  yield* atomically(writes)

  return (yield* getActivePlan())!
})

const ownedPlanDay = Effect.fn("ownedPlanDay")(function* (planDayId: number) {
  const user = yield* CurrentUser

  return (yield* effect(planDayOwned, { id: planDayId, userId: user.id })) ?? (yield* new NotFound({ what: `Plan day ${planDayId}` }))
})

const ownedPlanExercise = Effect.fn("ownedPlanExercise")(function* (planExerciseId: number) {
  const user = yield* CurrentUser

  const row = yield* effect(planExerciseOwned, { id: planExerciseId, userId: user.id })

  return row ? toPlanExercise(row) : yield* new NotFound({ what: `Plan exercise ${planExerciseId}` })
})

/** A day's exercises in order, with the superset each is in. */
const dayOrder = (planDayId: number) => effect(planDayOrder, { planDayId })

/**
 * Saves a day's order and supersets, and takes an exercise off the day if one is given, as one write.
 * Numbers saved only part of the way would join supersets that are next to each other for good.
 */
const saveDayOrder = Effect.fn("saveDayOrder")(function* (
  ids: ReadonlyArray<number>,
  supersets: ReadonlyArray<SupersetGroup>,
  removedId?: number,
) {

  const updates = ids.map((id, position) => planExercisePlace.bindParams({ id, position, superset: supersets[position] ?? null }))

  yield* atomically(removedId === undefined ? updates : [planExerciseDelete.bindParams({ id: removedId }), ...updates])
})

/** Puts an exercise in a superset with the one before it on its day, or parts them. */
const linkToPrevious = Effect.fn("linkToPrevious")(function* (planDayId: number, planExerciseId: number, linked: boolean) {
  const day = yield* dayOrder(planDayId)
  const index = day.findIndex((row) => row.id === planExerciseId)

  yield* saveDayOrder(day.map((row) => row.id), withLink(day.map((row) => row.superset), index, linked))
})

export const addPlanDay = Effect.fn("addPlanDay")(function* (name: string) {
  const plan = yield* getActivePlan()

  if (!plan) {
    const created = yield* createPlan({ name: "My plan", days: [{ name, exercises: [] }] }, "user")

    return created.days[0]!.id
  }

  const position = Math.max(-1, ...plan.days.map((day) => day.position)) + 1

  const day = yield* effect(planDayAdd, { planId: plan.id, position, name })

  return day.id
})

/** Where an item lands after moving one place up or down a list. Null when it is already at that end. */
const moved = (ids: ReadonlyArray<number>, id: number, direction: Direction): ReadonlyArray<number> | null => {
  const from = ids.indexOf(id)
  const to = direction === "up" ? from - 1 : from + 1

  if (from === -1 || to < 0 || to >= ids.length) return null

  return ids.map((current, index) => (index === from ? ids[to]! : index === to ? id : current))
}

export const movePlanDay = Effect.fn("movePlanDay")(function* (planDayId: number, direction: Direction) {
  const day = yield* ownedPlanDay(planDayId)

  const siblings = yield* effect(planDays, { planId: day.planId })

  const order = moved(siblings.map((row) => row.id), day.id, direction)

  if (!order) return

  yield* Effect.forEach(order, (id, position) => effect(planDayMove, { id, position }))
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
  const day = yield* ownedPlanDay(planDayId)
  yield* effect(planDayExercisesDelete, { planDayId: day.id })
  yield* effect(planDayDelete, { id: day.id })
})

export const addPlanExercise = Effect.fn("addPlanExercise")(function* (
  planDayId: number,
  input: ExercisePrescription,
) {
  const day = yield* ownedPlanDay(planDayId)

  const existing = yield* dayOrder(day.id)

  if (existing.length === 0) yield* checkSupersetLinks([input])

  const { next } = yield* effect(planExerciseNextPosition, { planDayId: day.id })
  const { id } = yield* effect(planExerciseAdd, { planDayId: day.id, ...(yield* newPlanExercise(next, input)) })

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
  const user = yield* CurrentUser
  yield* effect(adjustmentAdd, { ...entry, userId: user.id, createdAt: yield* now })
})

/** Changes a prescription. A changed target weight is recorded as an adjustment so the user can see why. */
export const updatePlanExercise = Effect.fn("updatePlanExercise")(function* (
  planExerciseId: number,
  patch: PlanExercisePatch,
  source: AdjustmentSource,
  reason?: string,
) {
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
  yield* effect(planExerciseUpdate, {
    ...next,
    id: existing.id,
    autoProgress: next.autoProgress ? 1 : 0,
    missStreak: weightChanged ? 0 : existing.missStreak,
  })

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

const ownedWorkout = Effect.fn("ownedWorkout")(function* (workoutId: number) {
  const user = yield* CurrentUser

  return (yield* effect(workoutOwned, { id: workoutId, userId: user.id })) ?? (yield* new NotFound({ what: `Workout ${workoutId}` }))
})

export const getActiveWorkout = Effect.fn("getActiveWorkout")(function* () {
  const user = yield* CurrentUser

  return yield* effect(workoutActive, { userId: user.id })
})

/** Starts a workout for a plan day. Only one workout is in progress at a time, so an open one is returned as is. */
export const startWorkout = Effect.fn("startWorkout")(function* (planDayId: number) {
  const user = yield* CurrentUser
  const active = yield* getActiveWorkout()

  if (active) return active.id
  const day = yield* ownedPlanDay(planDayId)

  const started = yield* effect(workoutStart, { userId: user.id, planDayId: day.id, name: day.name, startedAt: yield* now })

  return started.id
})

/** Starts a workout that follows no plan day. Exercises are added to it as the session goes. */
export const startOpenWorkout = Effect.fn("startOpenWorkout")(function* () {
  const user = yield* CurrentUser
  const active = yield* getActiveWorkout()

  if (active) return active.id

  const started = yield* effect(workoutStart, { userId: user.id, planDayId: null, name: "Open workout", startedAt: yield* now })

  return started.id
})

const setsOf = (workoutId: number) => Effect.map(effect(workoutSets, { workoutId }), (sets) => sets.map(withSetType))

const previousSets = Effect.fn("previousSets")(function* (exerciseId: number, before: Workout) {
  const user = yield* CurrentUser

  const sets = yield* effect(workoutSetsPrevious, { userId: user.id, exerciseId, before: before.startedAt })

  return sets.map(withSetType)
})

const adjustmentsWhere = Effect.fn("adjustmentsWhere")(function* (filter: { workoutId?: number; limit: number }) {
  const user = yield* CurrentUser

  return yield* effect(adjustmentList, { userId: user.id, workoutId: filter.workoutId, limit: filter.limit })
})

export const listAdjustments = (limit: number) => adjustmentsWhere({ limit })

/** The exercises in a finished workout whose best set beat the best from all earlier workouts. */
const recordExerciseIds = Effect.fn("recordExerciseIds")(function* (workout: Workout) {
  const user = yield* CurrentUser

  const rows = yield* effect(workoutRecords, { userId: user.id, workoutId: workout.id, startedAt: workout.startedAt })

  return rows.flatMap((row) => (row.here !== null && row.before !== null && row.here > row.before ? [row.exerciseId] : []))
})

export const getWorkoutDetail = Effect.fn("getWorkoutDetail")(function* (workoutId: number) {
  const workout = yield* ownedWorkout(workoutId)
  const sets = yield* setsOf(workout.id)

  const targets =
    workout.planDayId === null
      ? []
      : (yield* effect(planExercisesOfDay, { planDayId: workout.planDayId })).map(toPlanExercise)

  const swaps = yield* effect(workoutSwaps, { workoutId: workout.id })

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
    const extras = yield* effect(workoutExtras, { workoutId: workout.id })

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

  const notes = yield* effect(workoutNotes, { workoutId: workout.id })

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

  const health = yield* effect(workoutHealth, { workoutId: workout.id })

  return { workout, exercises, adjustments, records, health } satisfies WorkoutDetail
})

/**
 * Logs one set and returns its id. With a client key, logging the same set again
 * returns the set already there instead of adding another.
 */
export const logSet = Effect.fn("logSet")(function* (
  workoutId: number,
  input: SetInput & { readonly exerciseId: number; readonly clientKey?: string | undefined },
) {
  const user = yield* CurrentUser
  const workout = yield* ownedWorkout(workoutId)
  const clientKey = input.clientKey ?? null

  if (clientKey !== null) {
    const already = yield* effect(workoutSetByClientKey, { workoutId: workout.id, clientKey })

    if (already) return already.id
  }

  if (workout.finishedAt !== null) return yield* new Invalid({ reason: "This workout is already finished" })

  const exercise = yield* effect(exerciseById, { id: input.exerciseId, userId: user.id })

  if (!exercise) return yield* new NotFound({ what: `Exercise ${input.exerciseId}` })

  if (isCardio(exercise.name) && !input.durationSeconds) {
    return yield* new Invalid({ reason: `Enter how long you did ${exercise.name} for` })
  }

  const planExercise =
    workout.planDayId === null
      ? null
      : yield* effect(workoutPlanExerciseFor, { planDayId: workout.planDayId, exerciseId: input.exerciseId })

  const added = yield* effect(workoutSetAdd, {
    workoutId: workout.id,
    exerciseId: input.exerciseId,
    planExerciseId: planExercise?.id ?? null,
    weight: input.weight,
    reps: input.reps,
    rpe: input.rpe ?? null,
    durationSeconds: input.durationSeconds ?? null,
    distance: input.distance || null,
    note: input.note?.trim() ?? "",
    type: input.type ?? "working",
    clientKey,
    createdAt: yield* now,
  })

  return added.id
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
  const workout = yield* ownedWorkout(workoutId)

  if (workout.finishedAt !== null) return yield* new Invalid({ reason: "This workout is already finished" })

  const planned = yield* effect(workoutSwappable, { planDayId: workout.planDayId })

  const original = planned.find((item) => item.id === planExerciseId)

  if (!original) return yield* new NotFound({ what: "That exercise in this workout" })

  const current = yield* effect(workoutSwapCurrent, { workoutId: workout.id, planExerciseId: original.id })
  const outgoingId = current?.exerciseId ?? original.exerciseId
  const logged = yield* effect(workoutSetOfExercise, { workoutId: workout.id, exerciseId: outgoingId })

  if (logged) return yield* new Invalid({ reason: "Remove the sets you logged for it before swapping" })

  const replacementId = yield* exerciseIdFor(exerciseName, original.muscleGroup)

  // A note on the exercise going out would stay hidden and come back if it returned, so it goes with it.
  if (replacementId !== outgoingId) {
    yield* effect(workoutNoteDelete, { workoutId: workout.id, exerciseId: outgoingId })
  }

  if (replacementId === original.exerciseId) {
    yield* effect(workoutSwapDelete, { workoutId: workout.id, planExerciseId: original.id })

    return
  }

  if (planned.some((item) => item.exerciseId === replacementId)) {
    return yield* new Invalid({ reason: `${exerciseName} is already in this workout` })
  }

  const taken = yield* effect(workoutSwapTaken, { workoutId: workout.id, exerciseId: replacementId, planExerciseId: original.id })

  if (taken) return yield* new Invalid({ reason: `${exerciseName} is already in this workout` })

  yield* effect(workoutSwapSave, { workoutId: workout.id, planExerciseId: original.id, exerciseId: replacementId })
})

/** Adds an exercise to a workout in progress, on top of whatever the plan prescribes. */
export const addWorkoutExercise = Effect.fn("addWorkoutExercise")(function* (workoutId: number, exerciseName: string) {
  const detail = yield* getWorkoutDetail(workoutId)

  if (detail.workout.finishedAt !== null) return yield* new Invalid({ reason: "This workout is already finished" })

  const exerciseId = yield* exerciseIdFor(exerciseName, "")

  if (detail.exercises.some((exercise) => exercise.exerciseId === exerciseId)) {
    return yield* new Invalid({ reason: `${exerciseName} is already in this workout` })
  }

  yield* effect(workoutExtraAdd, { workoutId, exerciseId })
})

/** Takes an added exercise back out of a workout. Only allowed while it has no sets. */
export const removeWorkoutExercise = Effect.fn("removeWorkoutExercise")(function* (
  workoutId: number,
  exerciseId: number,
) {
  const workout = yield* ownedWorkout(workoutId)

  const logged = yield* effect(workoutSetOfExercise, { workoutId: workout.id, exerciseId })

  if (logged) return yield* new Invalid({ reason: "Remove its sets first" })

  yield* effect(workoutExtraDelete, { workoutId: workout.id, exerciseId })
  yield* effect(workoutNoteDelete, { workoutId: workout.id, exerciseId })
})

const ownedSet = Effect.fn("ownedSet")(function* (setId: number) {
  const user = yield* CurrentUser

  const row = (yield* effect(workoutSetOwned, { id: setId, userId: user.id })) ?? (yield* new NotFound({ what: `Set ${setId}` }))

  if (row.finishedAt !== null) return yield* new Invalid({ reason: "This workout is already finished" })

  return row
})

export const updateSet = Effect.fn("updateSet")(function* (setId: number, input: SetInput) {
  const set = yield* ownedSet(setId)
  yield* effect(workoutSetUpdate, {
    id: set.id,
    weight: input.weight,
    reps: input.reps,
    rpe: input.rpe ?? null,
    durationSeconds: input.durationSeconds ?? null,
    distance: input.distance || null,
    note: input.note?.trim() ?? "",
    type: input.type ?? null,
  })
})

/** Writes the note on one exercise in a workout, finished or not. An empty note removes it. */
export const setExerciseNote = Effect.fn("setExerciseNote")(function* (workoutId: number, exerciseId: number, note: string) {
  const detail = yield* getWorkoutDetail(workoutId)
  const workout = detail.workout
  const body = note.trim()

  // Only an exercise the workout shows: planned, swapped in, added, or with sets logged.
  if (!detail.exercises.some((exercise) => exercise.exerciseId === exerciseId)) {
    return yield* new NotFound({ what: "That exercise in this workout" })
  }

  if (body === "") {
    yield* effect(workoutNoteDelete, { workoutId: workout.id, exerciseId })

    return
  }

  yield* effect(workoutNoteSave, { workoutId: workout.id, exerciseId, body })
})

export const deleteSet = Effect.fn("deleteSet")(function* (setId: number) {
  const set = yield* ownedSet(setId)
  yield* effect(workoutSetDelete, { id: set.id })
})

export const discardWorkout = Effect.fn("discardWorkout")(function* (workoutId: number) {
  const workout = yield* ownedWorkout(workoutId)
  yield* atomically([
    workoutSetsDelete.bindParams({ workoutId: workout.id }),
    workoutSwapsDelete.bindParams({ workoutId: workout.id }),
    workoutExtrasDelete.bindParams({ workoutId: workout.id }),
    workoutNotesDelete.bindParams({ workoutId: workout.id }),
    workoutDelete.bindParams({ id: workout.id }),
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
  const user = yield* CurrentUser
  const detail = yield* getWorkoutDetail(workoutId)

  if (detail.workout.finishedAt !== null) return { discarded: false, adjustments: detail.adjustments }

  if (detail.exercises.every((exercise) => exercise.sets.length === 0)) {
    yield* discardWorkout(workoutId)

    const none: ReadonlyArray<Adjustment> = []

    return { discarded: true, adjustments: none }
  }

  const finishedAt = yield* now

  const writes: Array<Bound> = [
    healthWorkoutsLink.bindParams({ userId: user.id, workoutId, startedAt: detail.workout.startedAt, finishedAt }),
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
        writes.push(planExerciseSetMissStreak.bindParams({ id: target.id, workoutId, missStreak: decision.missStreak }))
      }

      continue
    }

    writes.push(
      planExerciseProgress.bindParams({ id: target.id, workoutId, targetWeight: decision.newWeight, missStreak: decision.missStreak }),
      adjustmentAddByRule.bindParams({
        userId: user.id,
        exerciseId: exercise.exerciseId,
        workoutId,
        oldWeight: target.targetWeight,
        newWeight: decision.newWeight,
        reason: decision.reason,
        createdAt: finishedAt,
      }),
    )
  }

  yield* atomically([...writes, workoutFinish.bindParams({ id: workoutId, finishedAt })])

  return { discarded: false, adjustments: yield* adjustmentsWhere({ workoutId, limit: 50 }) }
})

/** The totals of every finished workout, which a list of the latest ones can't add up to. */
export const getWorkoutTotals = Effect.fn("getWorkoutTotals")(function* () {
  const user = yield* CurrentUser

  const totals: WorkoutTotals = yield* effect(workoutTotals, { userId: user.id })

  return totals
})

export const listWorkouts = Effect.fn("listWorkouts")(function* (limit: number) {
  const user = yield* CurrentUser

  return yield* effect(workoutList, { userId: user.id, limit })
})

export interface ActivityEntry {
  readonly startedAt: number
  readonly volume: number
  readonly kind: WorkoutKind
}

/**
 * When each finished workout happened, oldest first: all of them, so a long streak is counted in full.
 * Volume is only added up for the last eight days, which covers this week in any time zone, because
 * that is the only volume shown. Older workouts carry 0, so this stays cheap however long the history.
 */
export const listActivity = Effect.fn("listActivity")(function* () {
  const user = yield* CurrentUser
  const recent = (yield* now) - 8 * 86_400_000

  const rows = yield* effect(workoutActivity, { userId: user.id, volumeSince: recent, separator: EXERCISE_NAME_SEPARATOR })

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
  const user = yield* CurrentUser

  const rows = yield* effect(workoutCalendar, { userId: user.id, separator: EXERCISE_NAME_SEPARATOR })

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
  const user = yield* CurrentUser
  const exercise = options.exercise?.trim() || null

  const rows = yield* effect(workoutHistory, { userId: user.id, since: options.since, exercise })

  type MutableEntry = { exercise: string; note?: string; sets: Array<HistorySet> }

  type Mutable<T> = { -readonly [K in keyof T]: T[K] }

  const workouts = new Map<number, Omit<HistoryWorkout, "exercises"> & { exercises: Array<MutableEntry> }>()

  for (const row of rows.map(withSetType)) {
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
  const user = yield* CurrentUser

  const rows = yield* effect(workoutProgress, { userId: user.id, exerciseId })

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
  const user = yield* CurrentUser

  const found =
    ("id" in exercise
      ? yield* effect(exerciseById, { id: exercise.id, userId: user.id })
      : yield* effect(exerciseByName, { userId: user.id, name: exercise.name.trim() })) ?? (yield* new NotFound({ what: "Exercise" }))

  return { exercise: found, points: yield* progressPoints(found.id, limit) }
})

/** The progress for an exercise by name. An exercise the user has never planned or logged has none, which is not an error. */
export const getProgressByName = Effect.fn("getProgressByName")(function* (name: string, limit: number) {
  const user = yield* CurrentUser

  const found = yield* effect(exerciseByName, { userId: user.id, name: name.trim() })
  const points: ReadonlyArray<ProgressPoint> = found ? yield* progressPoints(found.id, limit) : []

  return { exercise: found, points }
})

/** Records a workout that already happened (told to the AI coach rather than logged in the app), with all its sets or not at all. */
export const logPastWorkout = Effect.fn("logPastWorkout")(function* (input: {
  readonly name: string
  readonly date?: string
  readonly notes?: string
  readonly exercises: ReadonlyArray<{ readonly exercise: string; readonly sets: ReadonlyArray<SetInput> }>
}) {
  const user = yield* CurrentUser
  const current = yield* now
  const startedAt = input.date ? Date.parse(input.date) : current

  if (Number.isNaN(startedAt)) return yield* new Invalid({ reason: `"${input.date}" is not a date` })

  if (startedAt > current + 86_400_000) return yield* new Invalid({ reason: "The workout date is in the future" })

  const sets: Array<Bound> = []

  for (const entry of input.exercises) {
    const exerciseId = yield* ensureExercise(entry.exercise)

    for (const [index, set] of entry.sets.entries()) {
      sets.push(
        workoutSetAddPast.bindParams({
          userId: user.id,
          exerciseId,
          setNumber: index + 1,
          weight: set.weight,
          reps: set.reps,
          rpe: set.rpe ?? null,
          durationSeconds: set.durationSeconds ?? null,
          distance: set.distance || null,
          note: set.note?.trim() ?? "",
          type: set.type ?? "working",
          createdAt: startedAt,
        }),
      )
    }
  }

  const [workout] = yield* atomically([
    workoutAddPast.bindParams({ userId: user.id, name: input.name, at: startedAt, notes: input.notes ?? "" }),
    ...sets,
  ])

  return workout.id
})

// ---------------------------------------------------------------- coach notes

export const addCoachNote = Effect.fn("addCoachNote")(function* (body: string) {
  const user = yield* CurrentUser
  yield* effect(coachNoteAdd, { userId: user.id, body, createdAt: yield* now })
})

export const listCoachNotes = Effect.fn("listCoachNotes")(function* (limit: number) {
  const user = yield* CurrentUser

  return yield* effect(coachNoteList, { userId: user.id, limit })
})

export const deleteCoachNote = Effect.fn("deleteCoachNote")(function* (noteId: number) {
  const user = yield* CurrentUser
  yield* effect(coachNoteDelete, { id: noteId, userId: user.id })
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
  const user = yield* CurrentUser

  yield* effect(measurementAdd, {
    userId: user.id,
    kind: input.kind,
    value: input.value,
    measuredAt: measuredAt ?? (yield* now),
  })
})

/** Body measurements, newest first. */
export const listMeasurements = Effect.fn("listMeasurements")(function* (limit: number) {
  const user = yield* CurrentUser

  const rows = yield* effect(measurementList, { userId: user.id, limit })

  return rows.map((row): Measurement => ({
    ...row,
    // SAFETY: measurements are written only with a kind from MeasurementInput's or HealthImport's schema.
    kind: row.kind as MeasurementKind,
  }))
})

export const deleteMeasurement = Effect.fn("deleteMeasurement")(function* (measurementId: number) {
  const user = yield* CurrentUser

  yield* effect(measurementDelete, { id: measurementId, userId: user.id })
})

/** The plan day that follows the most recently finished one, wrapping round. */
export const nextPlanDayId = (plan: Plan | null, lastPlanDayId: number | null): number | null => {
  if (!plan || plan.days.length === 0) return null
  const index = plan.days.findIndex((day) => day.id === lastPlanDayId)

  return plan.days[(index + 1) % plan.days.length]!.id
}

/** The plan day of the last finished workout that followed one. Walks from Health, open workouts and ones the coach logged follow none. */
const lastPlanDayId = Effect.fn("lastPlanDayId")(function* () {
  const user = yield* CurrentUser

  const last = yield* effect(workoutLastPlanDay, { userId: user.id })

  return last?.planDayId ?? null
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
