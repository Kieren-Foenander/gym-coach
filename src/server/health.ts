import { Array as Arr, Clock, Effect } from "effect"
import { effect } from "reylo/effect"
import {
  activityName,
  bodyValueFor,
  cardioExerciseFor,
  distanceFor,
  type HealthMetric,
  type HealthReading,
} from "~/domain/health"
import type { HealthImport } from "~/domain/schema"
import { CurrentUser, ensureExercise } from "./repo"
import healthCardioSetAdd from "./sql/health/cardio_set_add.sql"
import healthDailyClear from "./sql/health/daily_clear.sql"
import healthDailyList from "./sql/health/daily_list.sql"
import healthDailySave from "./sql/health/daily_save.sql"
import healthLoggedSetsDelete from "./sql/health/logged_sets_delete.sql"
import healthLoggedWorkoutsDelete from "./sql/health/logged_workouts_delete.sql"
import healthMeasurementsAdd from "./sql/health/measurements_add.sql"
import healthMeasurementsDelete from "./sql/health/measurements_delete.sql"
import healthWorkoutAdd from "./sql/health/workout_add.sql"
import healthWorkoutLog from "./sql/health/workout_log.sql"
import healthWorkoutOverlapping from "./sql/health/workout_overlapping.sql"
import healthWorkoutsDelete from "./sql/health/workouts_delete.sql"
import healthWorkoutsKnown from "./sql/health/workouts_known.sql"
import healthWorkoutsList from "./sql/health/workouts_list.sql"
import healthWorkoutsMadeFrom from "./sql/health/workouts_made_from.sql"
import healthWorkoutsOrphaned from "./sql/health/workouts_orphaned.sql"

/**
 * What the iPhone app brings in from Apple Health, and reading it back. Everything is keyed
 * by the id Health gave it, so the phone can send the same records again safely: after a
 * lost reply, say, or a sync that stopped halfway.
 */

const DAY_MS = 86_400_000

/** A workout in the app nobody finished counts as lasting this long, so it cannot swallow every later Health workout. */
const UNFINISHED_SPAN_MS = 4 * 3_600_000

type HealthWorkoutInput = NonNullable<HealthImport["workouts"]>[number]

export interface HealthImportResult {
  /** Measurements that were new. */
  readonly measurements: number
  /** Health workouts that were new, and how many of those became or joined a workout in the log. */
  readonly workouts: number
  readonly logged: number
  readonly days: number
}

const removeDeleted = Effect.fn("removeDeleted")(function* (ids: ReadonlyArray<string>) {
  const user = yield* CurrentUser

  if (ids.length === 0) return

  const healthIds = [...ids]

  yield* effect(healthMeasurementsDelete, { userId: user.id, healthIds })

  // A workout made from a Health workout goes with it. One logged in the app only loses the link.
  const made = yield* effect(healthWorkoutsMadeFrom, { userId: user.id, healthIds })

  yield* effect(healthWorkoutsDelete, { userId: user.id, healthIds })

  if (made.length === 0) return

  // Unless another copy of it (from a second app writing to Health, say) is still there.
  const orphaned = yield* effect(healthWorkoutsOrphaned, { ids: made.map((row) => row.id) })

  if (orphaned.length > 0) {
    const workoutIds = orphaned.map((row) => row.id)

    yield* effect(healthLoggedSetsDelete, { workoutIds })
    yield* effect(healthLoggedWorkoutsDelete, { userId: user.id, ids: workoutIds })
  }
})

/** The workout in the log that overlaps this span the most, if any does. */
const overlappingWorkout = Effect.fn("overlappingWorkout")(function* (startedAt: number, endedAt: number) {
  const user = yield* CurrentUser

  const overlapping = yield* effect(healthWorkoutOverlapping, { userId: user.id, startedAt, endedAt, unfinishedSpan: UNFINISHED_SPAN_MS })

  return overlapping?.id ?? null
})

/** Logs a cardio workout from Health as a finished workout with one timed set. */
const logCardio = Effect.fn("logCardio")(function* (workout: HealthWorkoutInput, exercise: string, exerciseId: number) {
  const user = yield* CurrentUser
  const distance = workout.distanceMeters ? distanceFor(workout.distanceMeters, user.unit) : null

  const logged = yield* effect(healthWorkoutLog, {
    userId: user.id,
    name: exercise,
    startedAt: workout.startedAt,
    finishedAt: workout.endedAt,
  })

  yield* effect(healthCardioSetAdd, {
    workoutId: logged.id,
    exerciseId,
    durationSeconds: Math.max(1, workout.durationSeconds),
    distance: distance || null,
    createdAt: workout.endedAt,
  })

  return logged.id
})

const importWorkouts = Effect.fn("importWorkouts")(function* (workouts: ReadonlyArray<HealthWorkoutInput>) {
  const user = yield* CurrentUser

  if (!Arr.isReadonlyArrayNonEmpty(workouts)) return { added: 0, logged: 0 }

  const known = yield* effect(healthWorkoutsKnown, { userId: user.id, healthIds: workouts.map((workout) => workout.healthId) })

  const seen = new Set(known.map((row) => row.healthId))
  const exerciseIds = new Map<string, number>()
  let added = 0
  let logged = 0

  for (const workout of workouts) {
    if (seen.has(workout.healthId)) continue
    seen.add(workout.healthId)

    // During a workout in the app (or one already brought in), it joins that one, so nothing is counted twice.
    let workoutId = yield* overlappingWorkout(workout.startedAt, workout.endedAt)
    const exercise = cardioExerciseFor(workout.activity, workout.indoor)

    if (workoutId === null && exercise !== null) {
      const exerciseId = exerciseIds.get(exercise) ?? (yield* ensureExercise(exercise))
      exerciseIds.set(exercise, exerciseId)
      workoutId = yield* logCardio(workout, exercise, exerciseId)
    }

    yield* effect(healthWorkoutAdd, {
      userId: user.id,
      healthId: workout.healthId,
      workoutId,
      activity: workout.activity,
      startedAt: workout.startedAt,
      endedAt: workout.endedAt,
      energyKcal: workout.energyKcal ?? null,
      avgHeartRate: workout.avgHeartRate ?? null,
    })

    added += 1

    if (workoutId !== null) logged += 1
  }

  return { added, logged }
})

/** Adds what the phone found in Health. Records already here are left as they are. */
export const importHealth = Effect.fn("importHealth")(function* (input: HealthImport) {
  const user = yield* CurrentUser

  yield* removeDeleted(input.deleted ?? [])

  const samples = (input.body ?? []).map((sample) => ({
    kind: sample.kind,
    value: bodyValueFor(sample.kind, sample.value, user.unit),
    measured_at: sample.measuredAt,
    health_id: sample.healthId,
  }))

  const measurements = samples.length === 0 ? [] : yield* effect(healthMeasurementsAdd, { userId: user.id, samples })
  const workouts = yield* importWorkouts(input.workouts ?? [])
  const daily = input.daily ?? []
  // A 0 means nothing was recorded that day, such as food deleted again in a tracker, so the day's number goes.
  const cleared = daily.flatMap(({ day, metric, value }) => (value === 0 ? [{ day, metric }] : []))
  const kept = daily.flatMap(({ day, metric, value }) => (value === 0 ? [] : [{ user_id: user.id, day, metric, value }]))

  if (cleared.length > 0) yield* effect(healthDailyClear, { userId: user.id, readings: cleared })

  if (kept.length > 0) yield* effect(healthDailySave, { readings: kept })

  return {
    measurements: measurements.length,
    workouts: workouts.added,
    logged: workouts.logged,
    days: new Set(daily.map((reading) => reading.day)).size,
  } satisfies HealthImportResult
})

/** Daily readings from the last `days` days, oldest first. */
export const listHealthDaily = Effect.fn("listHealthDaily")(function* (days: number) {
  const user = yield* CurrentUser
  const since = new Date((yield* Clock.currentTimeMillis) - days * DAY_MS).toISOString().slice(0, 10)

  const rows = yield* effect(healthDailyList, { userId: user.id, since })

  return rows.map((row): HealthReading => ({
    ...row,
    // SAFETY: health_daily is written only with a metric from HealthImport's schema.
    metric: row.metric as HealthMetric,
  }))
})

export interface HealthWorkoutEntry {
  readonly date: string
  readonly activity: string
  readonly minutes: number
  readonly energyKcal: number | null
  readonly avgHeartRate: number | null
  /** The workout in the log it belongs to, if any. */
  readonly loggedAs: string | null
}

/** Every workout Health recorded in the last `days` days, newest first, including ones the log does not show. */
export const listHealthWorkouts = Effect.fn("listHealthWorkouts")(function* (days: number) {
  const user = yield* CurrentUser
  const since = (yield* Clock.currentTimeMillis) - days * DAY_MS
  const rows = yield* effect(healthWorkoutsList, { userId: user.id, since })

  return rows.map(
    (row): HealthWorkoutEntry => ({
      date: new Date(row.startedAt).toISOString(),
      activity: activityName(row.activity),
      minutes: Math.round((row.endedAt - row.startedAt) / 60_000),
      energyKcal: row.energyKcal === null ? null : Math.round(row.energyKcal),
      avgHeartRate: row.avgHeartRate === null ? null : Math.round(row.avgHeartRate),
      loggedAs: row.loggedAs,
    }),
  )
})

/** Daily readings grouped by day, newest first, which is easier to read than one row per number. */
export const healthDays = (readings: ReadonlyArray<HealthReading>) => {
  const days = new Map<string, Partial<Record<HealthMetric, number>>>()

  for (const reading of readings) {
    const day = days.get(reading.day) ?? {}
    day[reading.metric] = reading.value
    days.set(reading.day, day)
  }

  return [...days].toReversed().map(([day, values]) => ({ day, ...values }))
}
