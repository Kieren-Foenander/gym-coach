import { formatClock } from "~/format"
import { isCardio } from "./catalog"
import { daysBetween, isDay, shiftDay } from "./days"
import { localDay } from "./health"
import { formatWeight } from "./progression"
import { distanceUnit, MEASUREMENT_KINDS, MEASUREMENT_LABELS, measurementUnit, type MeasurementKind, type Unit } from "./units"

/**
 * Goals with a target and a date: which numbers they can be about, where one started, how far it has
 * come, and whether that is on pace. Not the streak goals, which are about training often (streaks.ts).
 */

export const EXERCISE_METRICS = ["oneRepMax", "topSet", "cardioTime"] as const

export const GOAL_METRICS = [...EXERCISE_METRICS, ...MEASUREMENT_KINDS] as const

export type GoalMetric = (typeof GOAL_METRICS)[number]

export const GOAL_METRIC_LABELS: Record<GoalMetric, string> = {
  oneRepMax: "Estimated 1RM",
  topSet: "Heaviest set",
  cardioTime: "Cardio time",
  ...MEASUREMENT_LABELS,
}

/** Whether the target is above or below where the goal starts. A lift goes up and a time down; a measurement can go either way. */
export const GOAL_DIRECTIONS = ["up", "down"] as const

export type GoalDirection = (typeof GOAL_DIRECTIONS)[number]

export const GOAL_DIRECTION_LABELS: Record<GoalDirection, string> = { up: "Go up to it", down: "Go down to it" }

export const MAX_GOALS = 5

/** Most a target can be, which is a day in seconds for a cardio time. */
export const MAX_GOAL_TARGET = 86_400

/** Lengths the forms offer, in weeks from today. */
export const GOAL_WEEKS = [4, 8, 12, 26] as const

/** A value that was logged, and when. */
export interface GoalReading {
  readonly value: number
  readonly date: number
}

export interface Goal {
  readonly id: number
  readonly metric: GoalMetric
  /** Kept with the goal, because where it starts from can change with the log. */
  readonly direction: GoalDirection
  /** Null for a body measurement. */
  readonly exerciseName: string | null
  /** The distance a cardio time is over, else null. */
  readonly distance: number | null
  readonly target: number
  readonly startDay: string
  readonly targetDay: string
  /** Where it started from. Null until something is logged. */
  readonly start: GoalReading | null
  readonly current: GoalReading | null
}

const isMeasurement = (metric: GoalMetric): metric is MeasurementKind => MEASUREMENT_KINDS.some((kind) => kind === metric)

export const isExerciseMetric = (metric: GoalMetric): boolean => !isMeasurement(metric)

/** Whether an exercise suits a metric: a time is for cardio, a weight for anything else. */
export const metricSuits = (metric: GoalMetric, exercise: string): boolean => (metric === "cardioTime") === isCardio(exercise)

/** A goal starts from something logged this recently, so an old best does not make it reached at once. */
const BASELINE_DAYS = 90

const best = (metric: GoalMetric, readings: ReadonlyArray<GoalReading>): GoalReading | null =>
  readings.reduce<GoalReading | null>((found, reading) => {
    if (found === null) return reading

    // A measurement is what it was last time. A lift is the heaviest and a time the shortest.
    const better = isMeasurement(metric) || (metric === "cardioTime" ? reading.value < found.value : reading.value > found.value)

    return better ? reading : found
  }, null)

/**
 * Where a goal started and where it is now, from everything logged for it, oldest first. It starts from
 * the 90 days before it was set (the latest measurement, or the best lift or time), or else from the
 * first thing logged after. Now is the latest measurement, or the best lift or time since the start.
 */
export const goalProgress = (metric: GoalMetric, readings: ReadonlyArray<GoalReading>, createdAt: number) => {
  const since = createdAt - BASELINE_DAYS * 86_400_000
  const after = readings.filter((reading) => reading.date > createdAt)
  const start = best(metric, readings.filter((reading) => reading.date >= since && reading.date <= createdAt)) ?? after[0] ?? null

  return { start, current: start === null ? null : best(metric, [start, ...after]) }
}

/** The way a goal has to go when its metric decides, or null for a measurement. */
export const fixedDirection = (metric: GoalMetric): GoalDirection | null => {
  if (isMeasurement(metric)) return null

  return metric === "cardioTime" ? "down" : "up"
}

/** Whether a value has got to the target. */
export const reaches = (direction: GoalDirection, value: number, target: number): boolean =>
  direction === "down" ? value <= target : value >= target

/** How a goal is going. Shown in its `data-state` too. */
export const GOAL_STATES = { waiting: "waiting", onPace: "on-pace", behind: "behind", reached: "reached", missed: "missed" } as const

export type GoalState = keyof typeof GOAL_STATES

export interface GoalPace {
  readonly state: GoalState
  /** How much of the way from the start to the target is done, 0 to 1. */
  readonly done: number
  /** How much would be done today on a straight line to the target, 0 to 1. */
  readonly due: number
  /** The value on that line today, or null with nothing logged. */
  readonly expected: number | null
  /** Negative once the date has passed. */
  readonly daysLeft: number
}

const unitInterval = (value: number) => Math.min(1, Math.max(0, value))

/**
 * Whether a goal is on pace on a day: at least as far as a straight line from the start to the target,
 * with a tenth of the time (a week at most) of grace, because lifts and weigh-ins come every few days.
 */
export const goalPace = (goal: Goal, today: string): GoalPace => {
  const { metric, direction, start, current, target, targetDay } = goal
  const daysLeft = daysBetween(today, targetDay)

  if (start === null || current === null) return { state: daysLeft < 0 ? "missed" : "waiting", done: 0, due: 0, expected: null, daysLeft }

  // A goal whose first reading came later has its line drawn from there.
  const firstDay = localDay(start.date)
  const from = firstDay > goal.startDay ? firstDay : goal.startDay
  const total = Math.max(1, daysBetween(from, targetDay))
  const elapsed = Math.min(total, Math.max(0, daysBetween(from, today)))
  const due = elapsed / total
  const step = metric === "cardioTime" ? 1 : 10
  // A first measurement already past the target leaves nothing to go: it is reached, until a later one is not.
  const togo = reaches(direction, start.value, target) ? 0 : target - start.value
  const expected = Math.round((target - togo * (1 - due)) * step) / step

  if (reaches(direction, current.value, target)) return { state: "reached", done: 1, due, expected, daysLeft }

  const done = togo === 0 ? 0 : unitInterval((current.value - start.value) / togo)
  const grace = Math.min(7, total / 10)

  if (daysLeft < 0) return { state: "missed", done, due, expected, daysLeft }

  return { state: done >= (elapsed - grace) / total ? "onPace" : "behind", done, due, expected, daysLeft }
}

// ---------------------------------------------------------------- words

export const formatGoalValue = (metric: GoalMetric, value: number, unit: Unit): string => {
  if (metric === "cardioTime") return formatClock(value)

  const suffix = isMeasurement(metric) ? measurementUnit(metric, unit) : unit

  return `${formatWeight(value)}${suffix === "%" ? "" : " "}${suffix}`
}

export const goalTitle = (goal: Pick<Goal, "metric" | "exerciseName" | "distance">, unit: Unit): string => {
  if (goal.exerciseName === null) return GOAL_METRIC_LABELS[goal.metric]

  if (goal.metric === "cardioTime") return `${goal.exerciseName} · ${formatWeight(goal.distance ?? 0)} ${distanceUnit(unit)}`

  return `${goal.exerciseName} · ${GOAL_METRIC_LABELS[goal.metric].toLowerCase().replace("1rm", "1RM")}`
}

const describeLeft = (days: number) => {
  if (days === 0) return "last day"

  if (days < 14) return days === 1 ? "1 day left" : `${days} days left`

  return `${Math.round(days / 7)} weeks left`
}

/** One line on how a goal is going, such as "On pace · 6 weeks left". */
export const describePace = (goal: Goal, pace: GoalPace, unit: Unit): string => {
  if (pace.state === "reached") return "Reached"

  if (pace.state === "missed") return "The date has passed"

  if (pace.state === "waiting") return `Nothing logged yet · ${describeLeft(pace.daysLeft)}`

  if (pace.state === "onPace") return `On pace · ${describeLeft(pace.daysLeft)}`

  return `Behind · ${formatGoalValue(goal.metric, pace.expected ?? goal.target, unit)} expected by now · ${describeLeft(pace.daysLeft)}`
}

// ---------------------------------------------------------------- the form

/** The form for a goal in both clients, as typed. */
export interface GoalForm {
  readonly metric: GoalMetric
  /** For a measurement. Null until picked. */
  readonly direction: GoalDirection | null
  readonly exercise: string
  readonly distance: string
  readonly target: string
  readonly targetDay: string
}

export const emptyGoalForm = (today: string): GoalForm => ({
  metric: "oneRepMax",
  direction: null,
  exercise: "",
  distance: "5",
  target: "",
  targetDay: shiftDay(today, 12 * 7),
})

export const goalFormFor = (goal: Goal): GoalForm => ({
  metric: goal.metric,
  direction: goal.direction,
  exercise: goal.exerciseName ?? "",
  distance: formatWeight(goal.distance ?? 0),
  target: goal.metric === "cardioTime" ? formatClock(goal.target) : formatWeight(goal.target),
  targetDay: goal.targetDay,
})

const readNumber = (text: string): number | null => {
  const value = Number(text.trim().replace(",", "."))

  return text.trim() === "" || !Number.isFinite(value) || value <= 0 ? null : value
}

/** Reads a time typed as minutes ("25"), minutes and seconds ("24:30") or with hours ("1:45:00"), in seconds. */
export const readTime = (text: string): number | null => {
  if (!/^\d+(:[0-5]?\d){0,2}$/.test(text.trim())) return null

  const parts = text.trim().split(":").map(Number)
  const seconds = parts.length === 1 ? parts[0]! * 60 : parts.reduce((total, part) => total * 60 + part, 0)

  return seconds > 0 ? seconds : null
}

export interface GoalValues {
  readonly metric: GoalMetric
  readonly direction?: GoalDirection
  readonly exercise?: string
  readonly distance?: number
  readonly target: number
  readonly targetDay: string
}

/** What the form says, or what to fix in it. */
export const readGoalForm = (form: GoalForm, today: string): { readonly goal: GoalValues } | { readonly problem: string } => {
  const timed = form.metric === "cardioTime"
  const target = timed ? readTime(form.target) : readNumber(form.target)
  const distance = readNumber(form.distance)

  if (isExerciseMetric(form.metric) && form.exercise === "") return { problem: "Pick an exercise" }

  if (timed && distance === null) return { problem: "Enter the distance" }

  if (!isExerciseMetric(form.metric) && form.direction === null) return { problem: "Pick whether it should go up or down" }

  if (target === null) return { problem: timed ? "Enter the time as minutes and seconds, such as 25:00" : "Enter a target above 0" }

  if (!isDay(form.targetDay)) return { problem: "Enter the date as year-month-day, such as 2027-03-31" }

  if (form.targetDay <= today) return { problem: "Pick a date after today" }

  const values = { metric: form.metric, target, targetDay: form.targetDay }

  if (!isExerciseMetric(form.metric) && form.direction !== null) return { goal: { ...values, direction: form.direction } }

  if (!timed || distance === null) return { goal: { ...values, exercise: form.exercise } }

  return { goal: { ...values, exercise: form.exercise, distance } }
}
