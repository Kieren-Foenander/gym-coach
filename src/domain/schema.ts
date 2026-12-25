import { Schema } from "effect"
import { HEALTH_BODY_KINDS, HEALTH_IMPORT_LIMITS, HEALTH_METRICS, HEALTH_VALUE_LIMITS } from "./health"
import { isDay } from "./days"
import { GOAL_DIRECTIONS, GOAL_METRICS, MAX_GOAL_TARGET } from "./goals"
import { exerciseKey, isPushEndpoint, isTimeZone, MINI_LIMITS, MINI_UNITS } from "./minis"
import { FOOD_LIMITS, TARGET_LIMITS } from "./nutrition"
import { SET_TYPES } from "./sets"
import { MAX_STREAK_GOALS, MAX_WEEKLY_TARGET, STREAK_ACTIVITIES, STREAK_PERIODS } from "./streaks"
import { MEASUREMENT_KINDS } from "./units"

export { distanceUnit, MEASUREMENT_KINDS, measurementUnit } from "./units"

export const Unit = Schema.Literals(["kg", "lb"])

export type Unit = typeof Unit.Type

const Text = (max: number) => Schema.String.check(Schema.isMaxLength(max))
const Name = Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(80))
const Int = (min: number, max: number) => Schema.Int.check(Schema.isBetween({ minimum: min, maximum: max }))
const Weight = Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 2000 }))
export const Id = Schema.Int.check(Schema.isGreaterThan(0))

export const Credentials = Schema.Struct({
  email: Schema.Trim.check(Schema.isPattern(/^[^\s@]+@[^\s@]+\.[^\s@]+$/), Schema.isMaxLength(200)),
  password: Schema.String.check(Schema.isMinLength(10), Schema.isMaxLength(200)),
})

export const SignUpInput = Schema.Struct({
  ...Credentials.fields,
  displayName: Name,
  inviteCode: Schema.optional(Text(200)),
})

/** One streak goal: what counts and how often. A daily goal's target is always 1. */
export const StreakGoal = Schema.Struct({
  activity: Schema.Literals(STREAK_ACTIVITIES).annotate({
    description:
      "training: any workout except walks. walking: walks only. any: anything logged, walks included. minis: days every mini workout target was met.",
  }),
  period: Schema.Literals(STREAK_PERIODS),
  target: Int(1, MAX_WEEKLY_TARGET).annotate({ description: "Days a week with a session that counts. Use 1 for a daily goal." }),
})

export type StreakGoal = typeof StreakGoal.Type

export const StreakGoals = Schema.Array(StreakGoal).check(Schema.isMinLength(1), Schema.isMaxLength(MAX_STREAK_GOALS))

export const ProfilePatch = Schema.Struct({
  displayName: Schema.optional(Name),
  unit: Schema.optional(Unit),
  goal: Schema.optional(Text(2000)),
  trainingContext: Schema.optional(Text(4000)),
  /** Daily targets for the food log. Null clears one. */
  calorieTarget: Schema.optional(Schema.NullOr(Int(TARGET_LIMITS.calories.min, TARGET_LIMITS.calories.max))),
  proteinTarget: Schema.optional(Schema.NullOr(Int(TARGET_LIMITS.protein.min, TARGET_LIMITS.protein.max))),
  /** What the calendar's streaks count, the first one leading. Replaces the saved goals. */
  streakGoals: Schema.optional(StreakGoals),
})

export type ProfilePatch = typeof ProfilePatch.Type

const SupersetWithPrevious = Schema.optional(
  Schema.Boolean.annotate({
    description:
      "true puts it in a superset with the exercise before it on the day: done back to back, with one rest after the round. Link three or more in a row for a circuit. The first exercise of a day has none before it.",
  }),
)

/** The prescription for one exercise on one day of a plan. */
export const ExercisePrescription = Schema.Struct({
  exercise: Name,
  muscleGroup: Schema.optional(Text(40)),
  sets: Int(1, 12),
  repMin: Int(1, 100),
  repMax: Int(1, 100),
  targetWeight: Schema.optional(Schema.NullOr(Weight)),
  increment: Schema.optional(Weight),
  restSeconds: Schema.optional(Int(0, 900)),
  notes: Schema.optional(Text(500)),
  autoProgress: Schema.optional(Schema.Boolean),
  supersetWithPrevious: SupersetWithPrevious,
})

export type ExercisePrescription = typeof ExercisePrescription.Type

export const PlanInput = Schema.Struct({
  name: Name,
  description: Schema.optional(Text(2000)),
  days: Schema.Array(
    Schema.Struct({ name: Name, exercises: Schema.Array(ExercisePrescription) }),
  ).check(Schema.isMinLength(1), Schema.isMaxLength(14)),
})

export type PlanInput = typeof PlanInput.Type

export const PlanExercisePatch = Schema.Struct({
  sets: Schema.optional(Int(1, 12)),
  repMin: Schema.optional(Int(1, 100)),
  repMax: Schema.optional(Int(1, 100)),
  targetWeight: Schema.optional(Schema.NullOr(Weight)),
  increment: Schema.optional(Weight),
  restSeconds: Schema.optional(Int(0, 900)),
  notes: Schema.optional(Text(500)),
  autoProgress: Schema.optional(Schema.Boolean),
  supersetWithPrevious: SupersetWithPrevious,
})

export type PlanExercisePatch = typeof PlanExercisePatch.Type

/** One logged set. Cardio is logged with weight 0, reps 0 and a duration, with a distance if there is one. */
export const SetInput = Schema.Struct({
  weight: Weight,
  reps: Int(0, 1000),
  rpe: Schema.optional(Schema.NullOr(Schema.Finite.check(Schema.isBetween({ minimum: 1, maximum: 10 })))),
  durationSeconds: Schema.optional(Schema.NullOr(Int(1, 86_400))),
  distance: Schema.optional(Schema.NullOr(Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1000 })))),
  /** Something to remember about this set, such as "left knee twinged". Empty or left out means none. */
  note: Schema.optional(Text(200)),
  /** Left out it is a working set, or the type a changed set already has: builds from before set types never send one. */
  type: Schema.optional(
    Schema.Literals(SET_TYPES).annotate({
      description:
        "working (the default), warmup (left out of volume, progress, personal bests and the progression rule), drop (a lighter set straight after another; counts in volume but is extra to the plan's sets) or failure (a working set taken until no more reps were possible).",
    }),
  ),
})

export type SetInput = typeof SetInput.Type

export type AdjustmentSource = "rule" | "ai" | "user"

export const MeasurementKind = Schema.Literals(MEASUREMENT_KINDS)

export type MeasurementKind = typeof MeasurementKind.Type

export const MeasurementInput = Schema.Struct({
  kind: MeasurementKind,
  value: Schema.Finite.check(Schema.isBetween({ minimum: 1, maximum: 1000 })),
})

export type MeasurementInput = typeof MeasurementInput.Type

const DAY_PATTERN = Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/)
const REAL_DAY = Schema.makeFilter((text: string) => isDay(text) || "Expected a real day as YYYY-MM-DD")

/** A calendar day on the user's device, as YYYY-MM-DD. */
export const Day = Schema.String.check(DAY_PATTERN, REAL_DAY)

/**
 * A day with a description for the coach. The description goes on before the checks, because
 * one put on after a custom check is left out of the JSON Schema the MCP client is shown.
 */
export const describedDay = (description: string) => Schema.String.annotate({ description }).check(DAY_PATTERN, REAL_DAY)

const Grams = Schema.optional(Schema.NullOr(Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: FOOD_LIMITS.grams }))))

/** One entry in the food log: a meal, a snack or a day's total. Macros are in grams and may be left out. */
export const FoodInput = Schema.Struct({
  description: Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(FOOD_LIMITS.description)),
  calories: Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: FOOD_LIMITS.calories })),
  protein: Grams,
  carbs: Grams,
  fat: Grams,
})

export type FoodInput = typeof FoodInput.Type

export const Direction = Schema.Literals(["up", "down"])

export type Direction = typeof Direction.Type

const HealthId = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(HEALTH_VALUE_LIMITS.healthId))
const Time = Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 8_640_000_000_000 }))
const Optional = (value: number) => Schema.optional(Schema.NullOr(Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: value }))))

const HealthList = <S extends Schema.Top>(item: S, max: number) => Schema.optional(Schema.Array(item).check(Schema.isMaxLength(max)))

/**
 * What the iPhone app found in Apple Health, in standard units: kilograms, metres, and
 * body fat as a fraction. See src/domain/health.ts for what the server does with each.
 */
export const HealthImport = Schema.Struct({
  /** Ids of records deleted in Health. */
  deleted: HealthList(HealthId, HEALTH_IMPORT_LIMITS.deleted),
  body: HealthList(
    Schema.Struct({
      healthId: HealthId,
      kind: Schema.Literals(HEALTH_BODY_KINDS),
      value: Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: HEALTH_VALUE_LIMITS.body })),
      measuredAt: Time,
    }),
    HEALTH_IMPORT_LIMITS.body,
  ),
  workouts: HealthList(
    Schema.Struct({
      healthId: HealthId,
      /** HealthKit's workout type number (HKWorkoutActivityType). */
      activity: Int(0, HEALTH_VALUE_LIMITS.activity),
      indoor: Schema.Boolean,
      startedAt: Time,
      endedAt: Time,
      durationSeconds: Int(0, HEALTH_VALUE_LIMITS.durationSeconds),
      distanceMeters: Optional(HEALTH_VALUE_LIMITS.distanceMeters),
      energyKcal: Optional(HEALTH_VALUE_LIMITS.energyKcal),
      avgHeartRate: Optional(HEALTH_VALUE_LIMITS.avgHeartRate),
    }),
    HEALTH_IMPORT_LIMITS.workouts,
  ),
  daily: HealthList(
    Schema.Struct({
      day: Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/)),
      metric: Schema.Literals(HEALTH_METRICS),
      value: Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: HEALTH_VALUE_LIMITS.daily })),
    }),
    HEALTH_IMPORT_LIMITS.daily,
  ),
})

export type HealthImport = typeof HealthImport.Type

// ---------------------------------------------------------------- goals

const GoalTarget = Schema.Finite.check(Schema.isBetween({ minimum: 0.1, maximum: MAX_GOAL_TARGET })).annotate({
  description: "In the profile's weight unit for a lift or bodyweight, percent for bodyFat, cm (kg users) or inches (lb users) for a tape measurement, seconds for cardioTime.",
})

const GoalDay = describedDay("The day to reach it by, as YYYY-MM-DD. After today.")

const GoalDirection = Schema.Literals(GOAL_DIRECTIONS).annotate({
  description:
    "For a body measurement only: whether it should go up or down to the target. Without it, a new goal goes toward the target from the latest measurement, so it is needed when none was logged in the last 90 days.",
})

/** A goal with a target and a date. src/domain/goals.ts says how each metric is read from the log. */
export const GoalInput = Schema.Struct({
  metric: Schema.Literals(GOAL_METRICS).annotate({
    description:
      "oneRepMax: best estimated one-rep max on an exercise. topSet: heaviest weight on an exercise. cardioTime: fastest time over a distance on a cardio exercise. The rest are body measurements, where weight is bodyweight.",
  }),
  direction: Schema.optional(GoalDirection),
  exercise: Schema.optional(Name),
  distance: Schema.optional(
    Schema.Finite.check(Schema.isBetween({ minimum: 0.1, maximum: 1000 })).annotate({ description: "For cardioTime only: km for kg users, miles for lb users." }),
  ),
  target: GoalTarget,
  targetDay: GoalDay,
})

export type GoalInput = typeof GoalInput.Type

export const GoalPatch = Schema.Struct({
  target: Schema.optional(GoalTarget),
  targetDay: Schema.optional(GoalDay),
  direction: Schema.optional(GoalDirection),
})

export type GoalPatch = typeof GoalPatch.Type

// ---------------------------------------------------------------- mini workouts

/** A minute of the day, 0 for midnight through 1440 for the midnight after. */
const MinuteOfDay = Int(0, 1440)

/** One daily mini workout target, such as 100 push-ups in nudges of about 25. */
export const MiniTargetInput = Schema.Struct({
  exercise: Name,
  unit: Schema.Literals(MINI_UNITS).annotate({ description: "reps, or seconds for a hold such as a plank." }),
  daily: Int(1, MINI_LIMITS.daily).annotate({ description: "How many to do in a day." }),
  chunk: Int(1, MINI_LIMITS.chunk).annotate({ description: "About how many one nudge asks for." }),
  growBy: Int(0, MINI_LIMITS.growBy).annotate({
    description: "Added to the daily target after a week with it met on every nudge day. 0 keeps it fixed.",
  }),
})

export type MiniTargetInput = typeof MiniTargetInput.Type

const TimeZone = Schema.String.check(
  Schema.isMaxLength(64),
  Schema.makeFilter((zone: string) => zone === "" || isTimeZone(zone) || "Expected a time zone such as Australia/Brisbane"),
)

interface WindowAndTargets {
  readonly startMinute: number
  readonly endMinute: number
  readonly targets: ReadonlyArray<{ readonly exercise: string }>
}

const SETTINGS_RULES = Schema.makeFilter((settings: WindowAndTargets) => {
  if (settings.endMinute - settings.startMinute < MINI_LIMITS.window) {
    return `Nudges need a window of at least ${MINI_LIMITS.window} minutes, ending after it starts`
  }

  const names = settings.targets.map((target) => exerciseKey(target.exercise))

  return new Set(names).size === names.length || "Each exercise can have one target"
})

/** Everything about mini workouts the user sets: the targets, and when nudges may come. */
export const MiniSettingsInput = Schema.Struct({
  targets: Schema.Array(MiniTargetInput).check(Schema.isMaxLength(MINI_LIMITS.targets)),
  nudges: Schema.Boolean.annotate({ description: "Whether nudges are sent. Targets count toward the day either way." }),
  days: Schema.Array(Int(0, 6))
    .check(Schema.isMaxLength(7), Schema.isUnique())
    .annotate({ description: "The days nudges come on, 0 for Monday through 6 for Sunday." }),
  startMinute: MinuteOfDay.annotate({ description: "When nudges may start, in minutes after midnight in the user's time zone." }),
  endMinute: MinuteOfDay.annotate({ description: "When nudges stop, in minutes after midnight." }),
  gapMinutes: Int(MINI_LIMITS.minGap, MINI_LIMITS.maxGap).annotate({ description: "The least time between two nudges, in minutes." }),
  timeZone: TimeZone.annotate({ description: "The user's IANA time zone, such as Australia/Brisbane." }),
  pausedUntil: Schema.NullOr(Day).annotate({ description: "No nudges before this day (YYYY-MM-DD). Null when not paused." }),
}).check(SETTINGS_RULES)

export type MiniSettingsInput = typeof MiniSettingsInput.Type

const Base64Url = (max: number) =>
  Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(max), Schema.isPattern(/^[A-Za-z0-9_-]+=*$/))

/** A browser's push subscription, as PushSubscription.toJSON() gives it. Only a known push service's address. */
export const PushSubscriptionInput = Schema.Struct({
  endpoint: Schema.String.check(
    Schema.isMaxLength(1000),
    Schema.makeFilter((endpoint: string) => isPushEndpoint(endpoint) || "Expected the address of a browser's push service"),
  ),
  keys: Schema.Struct({ p256dh: Base64Url(200), auth: Base64Url(100) }),
})

export type PushSubscriptionInput = typeof PushSubscriptionInput.Type

/**
 * Where the app is served from. The server takes it from the request, never from what a client
 * says, and names it to push services as who sends the nudges (src/server/push.ts vapidSubject).
 */
export const AppOrigin = Schema.String.check(Schema.isMaxLength(200), Schema.isPattern(/^https?:\/\/[A-Za-z0-9.-]+(:\d+)?$/))
