import { isCardio } from "~/domain/catalog"
import { formatWeight } from "~/domain/progression"
import { SET_TYPE_INFO, setTypeOf, type SetType } from "~/domain/sets"
import { distanceUnit, type Unit } from "~/domain/units"

export { formatWeight }

interface Prescription {
  readonly exerciseName: string
  readonly sets: number
  readonly repMin: number
  readonly repMax: number
  readonly targetWeight: number | null
}

export const formatReps = (repMin: number, repMax: number) => (repMin === repMax ? `${repMin}` : `${repMin}–${repMax}`)

const formatRounds = (count: number) => `${count} ${count === 1 ? "round" : "rounds"}`

/** A length of time for a cardio set: whole minutes as "20 min", anything else as a clock. */
export const formatDuration = (seconds: number) => (seconds % 60 === 0 ? `${seconds / 60} min` : formatClock(seconds))

interface Effort {
  readonly weight: number
  readonly reps: number
  readonly durationSeconds: number | null
  readonly distance: number | null
}

/** One logged set in a few characters: "60×8" for a lift, "20 min · 5 km" for cardio. */
export const formatSet = (set: Effort, unit: Unit) =>
  set.durationSeconds === null
    ? `${formatWeight(set.weight)}×${set.reps}`
    : [formatDuration(set.durationSeconds), ...(set.distance ? [`${formatWeight(set.distance)} ${distanceUnit(unit)}`] : [])].join(
        " · ",
      )

/** The same, saying what kind of set it was when it was not a working set: "40×8 warm-up". */
export const formatTypedSet = (set: Effort & { readonly type?: SetType | undefined }, unit: Unit) =>
  setTypeOf(set) === "working" ? formatSet(set, unit) : `${formatSet(set, unit)} ${SET_TYPE_INFO[setTypeOf(set)].label.toLowerCase()}`

export const formatPrescription = (target: Prescription, unit: string) => {
  if (isCardio(target.exerciseName)) return formatRounds(target.sets)

  const weight = target.targetWeight === null ? "find your weight" : `${formatWeight(target.targetWeight)} ${unit}`

  return `${target.sets} × ${formatReps(target.repMin, target.repMax)} · ${weight}`
}

export const formatClock = (totalSeconds: number) => {
  const seconds = Math.max(0, Math.floor(totalSeconds))
  const minutes = Math.floor(seconds / 60)

  return `${minutes}:${String(seconds % 60).padStart(2, "0")}`
}

const dayFormat = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short" })

export const formatDay = (timestamp: number) => dayFormat.format(timestamp)

const longDayFormat = new Intl.DateTimeFormat(undefined, { weekday: "long", day: "numeric", month: "long" })

/** A day in full, such as "Monday, November 9". */
export const formatLongDay = (timestamp: number) => longDayFormat.format(timestamp)

/** A calendar day and how many workouts it had, as a screen reader should say it. */
export const describeTrainingDay = (day: number, workouts: number, walks = 0, minis = false) => {
  const parts = [
    workouts > 0 ? `${workouts} ${workouts === 1 ? "workout" : "workouts"}` : null,
    walks > 0 ? `${walks} ${walks === 1 ? "walk" : "walks"}` : null,
    minis ? "mini workout targets met" : null,
  ].filter((part) => part !== null)

  return parts.length === 0 ? formatLongDay(day) : `${formatLongDay(day)}, ${parts.join(" and ")}`
}

export const formatVolume = (volume: number, unit: string) =>
  `${new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 }).format(volume)} ${unit}`

const COMPACT_STEPS = [
  { size: 1e9, suffix: "b" },
  { size: 1e6, suffix: "m" },
  { size: 1e3, suffix: "k" },
] as const

const oneDecimal = (value: number) => String(Math.round(value * 10) / 10)

/**
 * Large totals in short form: 12,480 becomes 12.5k. Written out by hand because
 * the phone's JavaScript engine does not have Intl's compact notation on iOS.
 */
export const formatCompact = (value: number) => {
  const size = Math.abs(value)
  const index = COMPACT_STEPS.findIndex((item) => size >= item.size)
  const step = COMPACT_STEPS[index]

  if (!step) return oneDecimal(value)

  // 999,960 would read 1000k at one decimal, so it is written with the step above.
  const larger = COMPACT_STEPS[index - 1]
  const used = larger && Math.round((size / step.size) * 10) / 10 >= 1000 ? larger : step

  return `${oneDecimal(value / used.size)}${used.suffix}`
}

interface Timed {
  readonly sets: number
  readonly restSeconds: number
  readonly superset?: number | null | undefined
}

const SECONDS_PER_SET = 40

/** A rough session length from the prescribed sets and rests, to the nearest 5 minutes. A superset rests once a round. */
export const estimateMinutes = (exercises: ReadonlyArray<Timed>) => {
  const work = exercises.reduce((total, item) => total + item.sets * SECONDS_PER_SET, 0)
  const alone = exercises.filter((item) => (item.superset ?? null) === null)
  const groups = new Set(exercises.flatMap((item) => item.superset ?? []))

  const shared = [...groups].map((group) => {
    const members = exercises.filter((item) => item.superset === group)

    return Math.max(...members.map((item) => item.sets)) * Math.max(...members.map((item) => item.restSeconds))
  })

  const rest = [...alone.map((item) => item.sets * item.restSeconds), ...shared].reduce((total, seconds) => total + seconds, 0)
  const seconds = work + rest

  return Math.max(5, Math.round(seconds / 300) * 5)
}
