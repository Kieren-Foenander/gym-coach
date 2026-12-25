import { Clock, Effect, Option, Schema } from "effect"
import type { SqlClient } from "effect/sql"
import type { SqlError } from "effect/sql/SqlError"
import { effect } from "reylo/effect"
import { daysBetween, daysFrom, shiftDay } from "~/domain/days"
import {
  afterAsk,
  chooseNudge,
  dayProgress,
  DEFAULT_MINI_SETTINGS,
  exerciseKey,
  firstNudgeDelay,
  grownTargets,
  isMet,
  isTimeZone,
  lastRunWithin,
  localTime,
  mondayOf,
  nextNudgeDelay,
  nudgeMessage,
  nudgesNeeded,
  nudgesOpen,
  sameExercise,
  settingsToday,
  weekBefore,
  type MiniEntry,
  type MiniProgress,
  type MiniSettings,
  type MiniTarget,
  type MiniUnit,
} from "~/domain/minis"
import { MiniSettingsInput, MiniTargetInput, type PushSubscriptionInput } from "~/domain/schema"
import { atomically } from "./atomically"
import { Invalid, NotFound } from "./errors"
import {
  dispatchPush,
  generateVapidKeys,
  preparePush,
  vapidSubject,
  type PreparedPush,
  type PushMessage,
  type PushOutcome,
  type Subscription,
} from "./push"
import { CurrentUser } from "./repo"
import miniDayAddForWrite from "./sql/minis/day_add_for_write.sql"
import miniDayEnsure from "./sql/minis/day_ensure.sql"
import miniDaySetTargets from "./sql/minis/day_set_targets.sql"
import miniDayUnplan from "./sql/minis/day_unplan.sql"
import miniDays from "./sql/minis/days.sql"
import miniDaysMet from "./sql/minis/days_met.sql"
import miniDaysRecompute from "./sql/minis/days_recompute.sql"
import miniDaysRecomputeOpen from "./sql/minis/days_recompute_open.sql"
import miniDaysReplan from "./sql/minis/days_replan.sql"
import miniDaysRetargetOpen from "./sql/minis/days_retarget_open.sql"
import miniNudgeAdd from "./sql/minis/nudge_add.sql"
import miniNudgeById from "./sql/minis/nudge_by_id.sql"
import miniNudgeDelete from "./sql/minis/nudge_delete.sql"
import miniNudgeDoneBySet from "./sql/minis/nudge_done_by_set.sql"
import miniNudgeDoneIfAnswered from "./sql/minis/nudge_done_if_answered.sql"
import miniNudgeLast from "./sql/minis/nudge_last.sql"
import miniNudgeReopen from "./sql/minis/nudge_reopen.sql"
import miniNudgeSkip from "./sql/minis/nudge_skip.sql"
import miniNudgeStillWanted from "./sql/minis/nudge_still_wanted.sql"
import miniNudgeUsers from "./sql/minis/nudge_users.sql"
import miniNudges from "./sql/minis/nudges.sql"
import miniRemovedKey from "./sql/minis/removed_key.sql"
import miniRemovedKeysAdd from "./sql/minis/removed_keys_add.sql"
import miniSetAdd from "./sql/minis/set_add.sql"
import miniSetByClientKey from "./sql/minis/set_by_client_key.sql"
import miniSetById from "./sql/minis/set_by_id.sql"
import miniSetDelete from "./sql/minis/set_delete.sql"
import miniSetKeyAdd from "./sql/minis/set_key_add.sql"
import miniSetKeysOn from "./sql/minis/set_keys_on.sql"
import miniSetLoggedAs from "./sql/minis/set_logged_as.sql"
import miniSetRekey from "./sql/minis/set_rekey.sql"
import miniSets from "./sql/minis/sets.sql"
import miniSetsNotAscii from "./sql/minis/sets_not_ascii.sql"
import miniSettings from "./sql/minis/settings.sql"
import miniSettingsWrite from "./sql/minis/settings_write.sql"
import pushKeys from "./sql/push/keys.sql"
import pushKeysAdd from "./sql/push/keys_add.sql"
import pushSubscribe from "./sql/push/subscribe.sql"
import pushSubscriptionForget from "./sql/push/subscription_forget.sql"
import pushSubscriptionSame from "./sql/push/subscription_same.sql"
import pushSubscriptions from "./sql/push/subscriptions.sql"
import pushTestClaim from "./sql/push/test_claim.sql"
import pushUnsubscribe from "./sql/push/unsubscribe.sql"
import workoutOpenSince from "./sql/workouts/open_since.sql"

/**
 * Mini workouts on the server: the settings, what was done each day, and the nudges. The
 * Worker's cron (src/server.ts) runs runNudges every few minutes, which sends whatever nudge is
 * due to each browser the user turned nudges on in. src/domain/minis.ts holds the rules.
 *
 * Many things can happen at once here: saves from two devices, the coach, the cron, and the
 * weekly review of growing targets. The rules that keep them from undoing one another:
 *   - the settings carry a revision, and a write of them names the revision it read; it goes in
 *     as one atomic batch with everything it changes about the days (writeSettings), so nothing
 *     ever sees new settings beside old day targets;
 *   - a day's targets follow the settings until the day has ended where the account is, then
 *     stay as they were; users.mini_open_from is the first day still following, and only moves
 *     forward, so a change of time zone cannot open an ended day again;
 *   - a day's plan (next_nudge_at) is only moved on from the value read, under the revision read;
 *   - whether a day is done is worked out by the database as it writes
 *     (src/server/sql/minis/days_recompute.sql).
 */

const MINUTE = 60_000

/** Ask a day either side of a phone's today at most, as the screens do; a coach may look back further. */
export const MAX_MINI_DAYS = 120

/** A nudge is held back while a workout started this recently is still open. */
const WORKOUT_HOLD_MS = 3 * 3_600_000
const WORKOUT_RETRY_MS = 15 * MINUTE

/** How many times a write refused because something changed meanwhile is worked out again. */
const ATTEMPTS = 5

// ---------------------------------------------------------------- settings

const decodeSettings = Schema.decodeUnknownOption(Schema.fromJsonString(MiniSettingsInput))
const decodeTargets = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(MiniTargetInput)))

/** The saved settings, or the defaults when there are none or they cannot be read. */
export const parseSettings = (json: string): MiniSettings =>
  json === "" ? DEFAULT_MINI_SETTINGS : Option.getOrElse(decodeSettings(json), () => DEFAULT_MINI_SETTINGS)

const parseTargets = (json: string): ReadonlyArray<MiniTarget> => Option.getOrElse(decodeTargets(json), () => [])

/** A day's targets as kept: each with the key its sets are matched by (exerciseKey), which the database judges the day by. */
const snapshotOf = (targets: ReadonlyArray<MiniTarget>) =>
  JSON.stringify(targets.map((target) => ({ ...target, key: exerciseKey(target.exercise) })))

interface Stored {
  readonly settings: MiniSettings
  readonly reviewedWeek: string
  readonly revision: number
  /** The first day still following the settings, as marked; empty when none has ended yet. */
  readonly openFrom: string
}

const settingsOf = Effect.fn("minis.settingsOf")(function* (userId: string) {
  const row = yield* effect(miniSettings, { userId })

  return {
    settings: parseSettings(row?.miniSettings ?? ""),
    reviewedWeek: row?.miniReviewedWeek ?? "",
    revision: row?.miniRevision ?? 0,
    openFrom: row?.miniOpenFrom ?? "",
  } satisfies Stored
})

/** The account's own today: the day in its saved time zone, or null before it has one. */
const accountToday = (settings: MiniSettings, time: number): string | null =>
  isTimeZone(settings.timeZone) ? localTime(settings.timeZone, time).day : null

const later = (a: string, b: string) => (a > b ? a : b)

/** The first day still following the settings: not before the mark, nor before the account's today. */
const openFromOf = (stored: Stored, time: number): string => later(stored.openFrom, accountToday(stored.settings, time) ?? "")

interface SettingsWrite {
  /** The week this write marks as reviewed, or null to leave the mark as it is. */
  readonly reviewedWeek: string | null
  /** The day the write is for, which plans its nudges again. */
  readonly day: string
  /**
   * The moment the whole change is worked out for: the week it reviews, its day and which days
   * have ended all follow from this one time, even if the write lands a moment later, past midnight.
   */
  readonly time: number
}

/**
 * Writes the settings if they are still at the revision `stored` read, and with them, in the
 * same atomic batch: the first day still open moves forward to today (in both the old time zone
 * and the new one, so a move west leaves the day that ended closed), every day still open takes
 * the new targets, the write's own day plans its nudges again, and each open day's done flag is
 * worked out again. Answers the new revision, or null when someone else wrote first.
 */
const writeSettings = Effect.fn("minis.writeSettings")(function* (userId: string, stored: Stored, settings: MiniSettings, write: SettingsWrite) {
  const { time } = write
  const json = JSON.stringify(settings)
  const revision = stored.revision + 1
  const targets = snapshotOf(settings.targets)
  const before = accountToday(stored.settings, time) ?? ""
  const after = accountToday(settings, time) ?? ""
  const token = crypto.randomUUID()
  // Each query after the first only does anything if the first went in: the token is this write's own.

  // Set keys kept before 0012 could make them are put right first, so the days this write judges
  // are judged as the app judges them. The day targets' keys are written by the batch itself.
  yield* repairSetKeys(userId)

  const [written] = yield* atomically([
    miniSettingsWrite.bindParams({
      userId,
      settings: json,
      revision,
      readRevision: stored.revision,
      token,
      reviewedWeek: write.reviewedWeek,
      todayBefore: before,
      todayAfter: after,
    }),
    miniDayAddForWrite.bindParams({ userId, day: write.day, targets, revision, token }),
    miniDaysRetargetOpen.bindParams({ userId, targets, revision, token }),
    miniDayUnplan.bindParams({ userId, day: write.day, token }),
    miniDaysRecomputeOpen.bindParams({ userId, token }),
  ])

  return written?.revision ?? null
})

// ---------------------------------------------------------------- days

export interface MiniDay {
  readonly day: string
  readonly targets: ReadonlyArray<MiniTarget>
  readonly progress: ReadonlyArray<MiniProgress>
  readonly met: boolean
}

const entriesOn = (userId: string, from: string, to: string) => effect(miniSets, { userId, from, to })

const dayRows = (userId: string, from: string, to: string) => effect(miniDays, { userId, from, to })

/**
 * Brings a day's keys up to date before it is judged: its sets' keys, and its targets' keys,
 * made by exerciseKey. Rows kept before the keys were (migration 0012 could only fold ASCII) are
 * put right the first time their day is touched; for any other day this changes nothing.
 */
/**
 * Puts right every set key of an account that 0012 could not make, in a fixed number of queries
 * whatever the history: 0012 folded ASCII alone, so only a name with something beyond ASCII can
 * have a key that differs from exerciseKey's, and only those are read.
 */
const repairSetKeys = Effect.fn("minis.repairSetKeys")(function* (userId: string) {
  const candidates = yield* effect(miniSetsNotAscii, { userId })

  const wrong = candidates.filter((set) => set.exerciseKey !== exerciseKey(set.exercise))

  if (wrong.length > 0) {
    yield* atomically(wrong.map((set) => miniSetRekey.bindParams({ id: set.id, exerciseKey: exerciseKey(set.exercise) })))
  }
})

const repairKeys = Effect.fn("minis.repairKeys")(function* (userId: string, day: string) {
  const sets = yield* effect(miniSetKeysOn, { userId, day })

  for (const set of sets) {
    if (set.exerciseKey !== exerciseKey(set.exercise)) {
      yield* effect(miniSetRekey, { id: set.id, exerciseKey: exerciseKey(set.exercise) })
    }
  }

  const row = (yield* dayRows(userId, day, day))[0]

  if (row && row.targets !== snapshotOf(parseTargets(row.targets))) {
    yield* effect(miniDaySetTargets, { userId, day, targets: snapshotOf(parseTargets(row.targets)), readTargets: row.targets })
  }
})

/** Works out again whether a day is done, from what is there when it runs. */
const recomputeMet = Effect.fn("minis.recomputeMet")(function* (userId: string, day: string) {
  yield* repairKeys(userId, day)
  yield* effect(miniDaysRecompute, { userId, day })
})

/**
 * Last week's targets grown as earned: a target set to grow goes up when it was met on every
 * nudge day of the week before `today`'s. Judged by the settings that held during that week.
 */
const grow = Effect.fn("minis.grow")(function* (userId: string, settings: MiniSettings, today: string) {
  if (!settings.targets.some((target) => target.growBy > 0)) return settings

  const week = weekBefore(today)
  const [rows, entries] = yield* Effect.all([dayRows(userId, week[0]!, week[6]!), entriesOn(userId, week[0]!, week[6]!)])

  const past = week.map((date) => {
    const row = rows.find((item) => item.day === date)

    return { day: date, progress: row ? dayProgress(parseTargets(row.targets), entries.filter((entry) => entry.day === date)) : [] }
  })

  return { ...settings, targets: grownTargets(settings.targets, settings.days, past) }
})

/**
 * Reviews last week once, in the account's own week (accountToday). A write refused because the
 * settings changed meanwhile is worked out again from the new ones, so a save made at the same
 * time (nudges turned off, say) is never undone. Answers the settings as they now stand.
 */
const reviewWeek = Effect.fn("minis.reviewWeek")(function* (userId: string) {
  const time = yield* Clock.currentTimeMillis

  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const stored = yield* settingsOf(userId)
    const today = accountToday(stored.settings, time)

    if (today === null || stored.reviewedWeek >= mondayOf(today)) return stored

    const next = yield* grow(userId, stored.settings, today)

    if ((yield* writeSettings(userId, stored, next, { reviewedWeek: mondayOf(today), day: today, time })) !== null) {
      return yield* settingsOf(userId)
    }
  }

  // Refused every time: someone else is writing the settings, and their write reviews the week.
  return yield* settingsOf(userId)
})

/**
 * The kept row for a day, with its targets up to date: a day still open (not ended where the
 * account is, or any day before the account has a time zone) has the latest settings' targets,
 * and one that has ended keeps the ones it had. A row is only made, or brought up to date, while
 * the settings it is made from are still the latest, and worked out again when they are not.
 * Last week is reviewed first.
 */
const ensureDay = Effect.fn("minis.ensureDay")(function* (userId: string, day: string) {
  const time = yield* Clock.currentTimeMillis

  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const stored = yield* reviewWeek(userId)
    const open = day >= openFromOf(stored, time)
    const existing = (yield* dayRows(userId, day, day))[0]

    if (existing && (!open || existing.targetsRevision >= stored.revision)) return { row: existing, stored }

    const written = yield* effect(miniDayEnsure, { userId, day, targets: snapshotOf(stored.settings.targets), revision: stored.revision })

    if (written && existing) yield* recomputeMet(userId, day)

    const row = (yield* dayRows(userId, day, day))[0]

    if (row && (written || !open || row.targetsRevision >= stored.revision)) return { row, stored }
  }

  return yield* new Invalid({ reason: "The settings were changing at the same time. Try again." })
})

/** Works out again whether a day's targets are all done, after a set is logged or removed. */
const refreshDay = Effect.fn("minis.refreshDay")(function* (userId: string, day: string) {
  yield* ensureDay(userId, day)
  yield* recomputeMet(userId, day)
})

// ---------------------------------------------------------------- calls

export interface MiniNudge {
  readonly id: number
  readonly day: string
  readonly exercise: string
  readonly unit: MiniUnit
  readonly amount: number
  readonly status: "sent" | "done" | "skipped"
  readonly sentAt: number
}

const checkSpan = (from: string, to: string) => {
  const span = daysBetween(from, to)

  if (span < 0) return Effect.fail(new Invalid({ reason: "The first day comes after the last" }))

  if (span >= MAX_MINI_DAYS) return Effect.fail(new Invalid({ reason: `Ask for at most ${MAX_MINI_DAYS} days at a time` }))

  return Effect.void
}

/**
 * Mini workouts from `from` to `to`: the settings, each day's progress against its targets (a
 * day not started yet shows the settings' targets), what was logged, the nudges sent, every day
 * the targets were met (for the streak), and what the browser needs to turn nudges on. A kept
 * day's progress and its place in the streak come from the same targets.
 */
export const getMinis = Effect.fn("getMinis")(function* (from: string, to: string) {
  const user = yield* CurrentUser

  yield* checkSpan(from, to)

  const { settings } = yield* settingsOf(user.id)

  // The days, their sets and the streak together, as they were at one moment, so they agree.
  const [rows, entries, metDays] = yield* atomically([
    miniDays.bindParams({ userId: user.id, from, to }),
    miniSets.bindParams({ userId: user.id, from, to }),
    miniDaysMet.bindParams({ userId: user.id }),
  ])

  const { nudges, devices, keys } = yield* Effect.all(
    {
      nudges: effect(miniNudges, { userId: user.id, from, to }),
      devices: effect(pushSubscriptions, { userId: user.id }),
      keys: vapidKeys,
    },
    { concurrency: 3 },
  )

  const days = daysFrom(from, to).map((day): MiniDay => {
    const row = rows.find((item) => item.day === day)
    const targets = row ? parseTargets(row.targets) : settings.targets
    const progress = dayProgress(targets, entries.filter((entry) => entry.day === day))

    return { day, targets, progress, met: isMet(progress) }
  })

  return {
    settings,
    days,
    entries,
    nudges,
    metDays: metDays.map((row) => row.day),
    // The endpoints let a browser tell whether its own subscription belongs to this account.
    push: { publicKey: keys.publicKey, devices: devices.length, endpoints: devices.map((row) => row.endpoint) },
  }
})

const sameTarget = (a: Pick<MiniTarget, "exercise" | "unit">) => (b: Pick<MiniTarget, "exercise" | "unit">) =>
  sameExercise(a.exercise, b.exercise) && a.unit === b.unit

/**
 * Only what the user changed overrides what is saved. A target sent with the daily amount the
 * form started from (`base`) keeps the saved one, which may have grown since the form was loaded,
 * on this device or another.
 */
const keepGrowth = (
  submitted: MiniSettings,
  base: ReadonlyArray<Pick<MiniTarget, "exercise" | "unit" | "daily">>,
  saved: MiniSettings,
): MiniSettings => ({
  ...submitted,
  targets: submitted.targets.map((target) => {
    const from = base.find(sameTarget(target))
    const now = saved.targets.find(sameTarget(target))

    return from && now && target.daily === from.daily ? { ...target, daily: now.daily } : target
  }),
})

/** How the settings change: from what is saved now to what to save. */
type SettingsChange = (saved: MiniSettings) => Effect.Effect<MiniSettings, Invalid>

/**
 * Changes the settings. `change` is worked out from the settings as saved when the write goes
 * in, and worked out again if they changed meanwhile, so two saves, the coach and the weekly
 * review never undo one another. Last week is reviewed first, by the settings that held then.
 * Every day still open takes the new targets straight away, and the day the user is on plans its
 * nudges again; that day is read in the new time zone, which is the device's, or is `deviceDay`
 * without one. `base` is the targets the change started from (keepGrowth); without it, what was
 * saved stands in. Answers the settings as saved.
 */
export const changeMinis = Effect.fn("changeMinis")(function* (
  deviceDay: string,
  change: SettingsChange,
  base?: ReadonlyArray<Pick<MiniTarget, "exercise" | "unit" | "daily">>,
  /** Why the settings as they would be saved, growth kept and all, cannot be. Null when they can. */
  check: (settings: MiniSettings) => string | null = () => null,
) {
  const user = yield* CurrentUser
  const time = yield* Clock.currentTimeMillis

  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const stored = yield* settingsOf(user.id)
    const before = accountToday(stored.settings, time)
    // Where the change moves the account to: a save made after a flight east may begin a new week there.
    const moved = accountToday(yield* change(stored.settings), time)
    // The week is reviewed by whichever today is later, old zone or new, and by the settings that held before.
    const today = before === null ? null : moved === null ? before : later(before, moved)
    const week = today !== null && stored.reviewedWeek < mondayOf(today) ? mondayOf(today) : null
    const saved = week !== null && today !== null ? yield* grow(user.id, stored.settings, today) : stored.settings
    const submitted = yield* change(saved)
    const settings = keepPause(stored.settings, keepGrowth(submitted, base ?? stored.settings.targets, saved), time)
    const refusal = check(settings)

    if (refusal !== null) return yield* new Invalid({ reason: refusal })
    // The first save with a time zone starts the weeks: there is no week before it to review.
    const first = before === null ? accountToday(settings, time) : null
    const reviewedWeek = week ?? (first === null ? null : mondayOf(first))
    const day = accountToday(settings, time) ?? deviceDay

    if ((yield* writeSettings(user.id, stored, settings, { reviewedWeek, day, time })) !== null) return settings
  }

  return yield* new Invalid({ reason: "The settings were changing at the same time. Try again." })
})

const sameValue = <A>(a: A, b: A) => JSON.stringify(a) === JSON.stringify(b)

/**
 * A list merged item by item: what is saved now, less what the form took out of what it loaded,
 * with what the form changed in place and what it added on the end. So two devices editing
 * different items (one removing Sit-Up, the other adding Pull-Up) both keep their edit.
 */
const mergeItems = <A>(
  submitted: ReadonlyArray<A>,
  loaded: ReadonlyArray<A>,
  saved: ReadonlyArray<A>,
  keyOf: (item: A) => string,
  /** An item both kept: what the form changed in it, on what is saved now. */
  mergeOne: (was: A, is: A, now: A) => A = (_, is) => is,
): ReadonlyArray<A> => {
  const before = new Map(loaded.map((item) => [keyOf(item), item]))
  const after = new Map(submitted.map((item) => [keyOf(item), item]))
  const now = new Set(saved.map(keyOf))

  const kept = saved.flatMap((item) => {
    const key = keyOf(item)
    const was = before.get(key)
    const is = after.get(key)

    if (was !== undefined && is === undefined) return []

    return [was !== undefined && is !== undefined && !sameValue(was, is) ? mergeOne(was, is, item) : item]
  })

  return [...kept, ...submitted.filter((item) => !before.has(keyOf(item)) && !now.has(keyOf(item)))]
}

/**
 * One target both a form and what is saved still have: each field the form changed replaces the
 * saved one, and the rest stay as saved, so two devices editing different fields both keep theirs.
 * A change of unit brings its amounts with it, which mean nothing in the other unit.
 */
const mergeTarget = (was: MiniTarget, is: MiniTarget, now: MiniTarget): MiniTarget => {
  if (is.unit !== was.unit) return { ...is, exercise: now.exercise }

  const field = <K extends "daily" | "chunk" | "growBy">(key: K) => (is[key] === was[key] ? now[key] : is[key])

  return { ...now, daily: field("daily"), chunk: field("chunk"), growBy: field("growBy") }
}

/**
 * What a form's save means, given the settings it was loaded with: only what the user changed in
 * it replaces what is saved now, which another device may have changed since. Targets and days
 * merge item by item (mergeItems); the window's start and end go together, so the two halves of
 * one change never mix with another's. The time zone and the pause are never the form's to change:
 * the time zone changes only when the user says to use the device's (useDeviceZone on the
 * screens), and the pause through pauseMinis. Without `loaded` (an older screen) the form is
 * taken whole, but for the pause.
 */
const mergeForm = (submitted: MiniSettings, loaded: MiniSettings | undefined, saved: MiniSettings): MiniSettings => {
  if (loaded === undefined) return { ...submitted, pausedUntil: saved.pausedUntil, timeZone: saved.timeZone === "" ? submitted.timeZone : saved.timeZone }

  const keep = <K extends keyof MiniSettings>(key: K): MiniSettings[K] => (sameValue(submitted[key], loaded[key]) ? saved[key] : submitted[key])
  const windowKept = submitted.startMinute === loaded.startMinute && submitted.endMinute === loaded.endMinute

  return {
    targets: mergeItems(submitted.targets, loaded.targets, saved.targets, (target) => exerciseKey(target.exercise), mergeTarget),
    nudges: keep("nudges"),
    days: mergeItems(submitted.days, loaded.days, saved.days, String).toSorted((a, b) => a - b),
    startMinute: windowKept ? saved.startMinute : submitted.startMinute,
    endMinute: windowKept ? saved.endMinute : submitted.endMinute,
    gapMinutes: keep("gapMinutes"),
    // A form only sets the time zone while none is saved; after that it moves through moveMinisZone alone.
    timeZone: saved.timeZone === "" ? submitted.timeZone : saved.timeZone,
    pausedUntil: saved.pausedUntil,
  }
}

/**
 * A pause running in the old time zone keeps running when the time zone changes: until the day
 * it would have ended, and at least through today in the new zone, so a move cannot end it early.
 */
const keepPause = (before: MiniSettings, after: MiniSettings, time: number): MiniSettings => {
  const was = accountToday(before, time)
  const now = accountToday(after, time)

  if (before.timeZone === after.timeZone || before.pausedUntil === null || was === null || now === null) return after

  // Over already in the old zone: a move west, to a zone still on the date it ended, cannot bring it back.
  if (before.pausedUntil <= was) return { ...after, pausedUntil: null }

  // The moment the pause would have ended, at midnight starting its last day in the old zone, read
  // in the new one: the pause runs through the new zone's day that moment falls in, and through today.
  const ends = startOfDayIn(before.timeZone, before.pausedUntil)
  const through = shiftDay(localTime(after.timeZone, ends - 1).day, 1)

  // The pause the form carried was the old zone's, read as dates: only the moment above counts.
  return { ...after, pausedUntil: later(through, shiftDay(now, 1)) }
}

/**
 * The moment a day begins in a time zone: the first minute whose local day is that day or later.
 * Found by searching the 26 hours either side of midnight UTC, which every zone's offset fits in,
 * so a day that starts at 01:00 after a daylight saving change, or one a zone skipped, is right too.
 */
const startOfDayIn = (timeZone: string, day: string): number => {
  const span = 26 * 60
  const midnight = Date.parse(`${day}T00:00:00Z`)
  let low = -span
  let high = span

  while (low < high) {
    const middle = Math.floor((low + high) / 2)

    if (localTime(timeZone, midnight + middle * 60_000).day >= day) high = middle
    else low = middle + 1
  }

  return midnight + low * 60_000
}

const decodeMerged = Schema.decodeUnknownEffect(MiniSettingsInput)

/**
 * Saves settings as a screen's form sends them: a three-way merge of what it was loaded with,
 * what it sends and what is saved now (mergeForm). Pausing and resuming go through pauseMinis.
 */
export const updateMinis = (
  deviceDay: string,
  submitted: MiniSettings,
  base?: ReadonlyArray<Pick<MiniTarget, "exercise" | "unit" | "daily">>,
  loaded?: MiniSettings,
) =>
  changeMinis(
    deviceDay,
    // What the merge makes is checked like anything sent: two devices' targets together may be too many, say.
    (saved) => {
      const conflict = mergeConflict(submitted, loaded, saved)

      if (conflict !== null) return Effect.fail(new Invalid({ reason: conflict }))

      return decodeMerged(mergeForm(submitted, loaded, saved)).pipe(
        Effect.mapError((error) => new Invalid({ reason: `These changes and another device's do not fit together. ${error.message}` })),
      )
    },
    base ?? loaded?.targets,
    // Checked on what would be saved, once a daily amount grown or changed elsewhere is kept.
    (settings) => {
      const over = settings.targets.find((target) => target.chunk > target.daily)

      return over === undefined
        ? null
        : `${over.exercise} would ask for more a nudge (${over.chunk}) than in a day (${over.daily}), with another device's change. Check it and save again.`
    },
  )

/**
 * An edit the form made that another device's change since makes meaningless: amounts for a
 * target whose unit was changed meanwhile (25 reps is not 25 seconds). The user is asked to look
 * again rather than have one silently replace the other. Null when there is none.
 */
const mergeConflict = (submitted: MiniSettings, loaded: MiniSettings | undefined, saved: MiniSettings): string | null => {
  if (loaded === undefined) return null

  for (const target of submitted.targets) {
    const was = loaded.targets.find((item) => sameExercise(item.exercise, target.exercise))
    const now = saved.targets.find((item) => sameExercise(item.exercise, target.exercise))

    // Added here and on another device since: unless both added the same, one would be lost.
    if (!was && now) {
      const same = now.unit === target.unit && now.daily === target.daily && now.chunk === target.chunk && now.growBy === target.growBy

      if (same) continue

      return `${now.exercise} was added on another device too. Check it and save again.`
    }

    if (!was || !now || now.unit === was.unit) continue

    const edited = target.daily !== was.daily || target.chunk !== was.chunk || target.growBy !== was.growBy || target.unit !== was.unit

    if (edited) return `${now.exercise} was changed to ${now.unit} on another device. Check it and save again.`
  }

  return null
}

/**
 * Pauses nudges for the rest of the account's today (true), or ends a pause (false), changing
 * nothing else that is saved. The day is the one nudges follow, in the saved time zone, so it is
 * the same day whatever the phone that asks says.
 */
export const pauseMinis = (deviceDay: string, pause: boolean) =>
  changeMinis(deviceDay, (saved) =>
    Effect.map(Clock.currentTimeMillis, (time) => ({
      ...saved,
      pausedUntil: pause ? shiftDay(settingsToday(saved, time, deviceDay), 1) : null,
    })),
  )

/**
 * Moves the nudges to another time zone, as asked on a screen whose device is in it, changing
 * nothing else that is saved. A pause running in the old zone keeps running (keepPause).
 */
export const moveMinisZone = (deviceDay: string, timeZone: string) =>
  changeMinis(deviceDay, (saved) => Effect.succeed({ ...saved, timeZone }))

export interface MiniSetInput {
  readonly day: string
  readonly exercise: string
  readonly amount: number
  readonly unit?: MiniUnit | undefined
  readonly nudgeId?: number | undefined
  readonly clientKey?: string | undefined
  /** The account the screen logged it under, when it says. */
  readonly account?: string | undefined
}

/** Where a set goes: the day and exercise it counts toward, and the nudge it answers. */
interface SetPlace {
  readonly day: string
  readonly exercise: string
  readonly unit: MiniUnit | undefined
  readonly nudgeId: number | null
}

/**
 * Logs what was done. Its unit is the day's target for the exercise, when there is one.
 *
 * A set that answers a nudge is what the nudge asked for, on the nudge's own day, whenever and on
 * whichever device it is answered, and a nudge takes one set: answering it again answers with
 * that set. Each step can be repeated, so a retry after a failure part of the way through (with
 * the same client key, or for the same nudge) finishes the job rather than logging twice.
 *
 * A phone a long way east of the account's time zone can be a day ahead of it, so the day after
 * the account's today can be logged; its targets keep following the settings until it is over.
 * Anything later cannot.
 */
export const logMini = Effect.fn("logMini")(function* (input: MiniSetInput) {
  const user = yield* CurrentUser
  const time = yield* Clock.currentTimeMillis

  const finish = Effect.fn("minis.finishSet")(function* (entry: MiniEntry) {
    if (entry.nudgeId !== null) {
      yield* effect(miniNudgeDoneBySet, { id: entry.nudgeId, setId: entry.id, userId: user.id })
    }

    yield* refreshDay(user.id, entry.day)

    return entry
  })

  // A screen still open on another account (signed out and in again elsewhere) cannot log to this one.
  if (input.account !== undefined && input.account !== user.id) {
    return yield* new Invalid({ reason: "You are signed in as someone else now. Open mini workouts again to log for this account." })
  }

  if (input.clientKey !== undefined) {
    const again = yield* effect(miniSetByClientKey, { userId: user.id, clientKey: input.clientKey })

    if (again) return yield* finish(again)

    // Taken back since, on this device or another: it stays taken back.
    const removed = yield* effect(miniRemovedKey, { userId: user.id, clientKey: input.clientKey })

    if (removed) return yield* new Invalid({ reason: "That set was taken back since, so it was not logged again." })
  }

  let set: SetPlace = { day: input.day, exercise: input.exercise, unit: input.unit, nudgeId: null }

  if (input.nudgeId !== undefined) {
    const nudge = yield* effect(miniNudgeById, { id: input.nudgeId, userId: user.id })

    if (!nudge) return yield* new NotFound({ what: `Nudge ${input.nudgeId}` })

    set = { day: nudge.day, exercise: nudge.exercise, unit: nudge.unit, nudgeId: nudge.id }
  } else {
    const today = accountToday((yield* settingsOf(user.id)).settings, time)

    if (today !== null && set.day > shiftDay(today, 1)) return yield* new Invalid({ reason: "That day has not started yet" })
  }

  const { row } = yield* ensureDay(user.id, set.day)
  const target = parseTargets(row.targets).find((item) => sameExercise(item.exercise, set.exercise))

  // A nudge's answer is what the nudge asked for, even if the day's targets have changed since.
  // Anything else takes the day's target for the exercise, for its unit and the way its name is written.
  const exercise = set.nudgeId !== null ? set.exercise : (target?.exercise ?? set.exercise)
  // A set is kept in the unit it was logged in: the one the screen showed, which a target
  // changed on another device since does not change. Without one, the day's target's.
  const unit = set.unit ?? target?.unit ?? "reps"

  // So the day is judged as the app judges it once the set is in.
  yield* repairKeys(user.id, set.day)

  // The set, its nudge answered and its day worked out again go in as one, so a failure part of
  // the way leaves nothing logged: a retry, with a fresh key or none, logs it once. A second
  // answer to the same nudge is left out by its unique index, and answered with the first.
  // A key taken back is checked in the same batch as the insert, so it cannot be taken back in between.
  const clientKey = input.clientKey ?? null

  const [inserted, , refused] = yield* atomically([
    miniSetAdd.bindParams({
      userId: user.id,
      day: set.day,
      exercise,
      exerciseKey: exerciseKey(exercise),
      unit,
      amount: input.amount,
      nudgeId: set.nudgeId,
      clientKey,
      createdAt: time,
    }),
    miniSetKeyAdd.bindParams({ userId: user.id, clientKey, nudgeId: set.nudgeId }),
    miniRemovedKey.bindParams({ userId: user.id, clientKey }),
    miniNudgeDoneIfAnswered.bindParams({ id: set.nudgeId, userId: user.id }),
    miniDaysRecompute.bindParams({ userId: user.id, day: set.day }),
  ])

  if (refused) return yield* new Invalid({ reason: "That set was taken back since, so it was not logged again." })

  const entry = inserted ?? (yield* effect(miniSetLoggedAs, { userId: user.id, nudgeId: set.nudgeId, clientKey }))

  if (!entry) return yield* new Invalid({ reason: "That set could not be logged. Try again." })

  return entry
})

/**
 * Takes a set back. The set goes, its nudge is open again and its day's done flag is worked out
 * again in one atomic batch, so a failure part of the way leaves nothing changed, and a retry finds the set still there.
 */
export const deleteMini = Effect.fn("deleteMini")(function* (entryId: number) {
  const user = yield* CurrentUser

  const removed = yield* effect(miniSetById, { id: entryId, userId: user.id })

  if (!removed) return yield* new NotFound({ what: `Mini workout set ${entryId}` })

  // So the day is judged as the app judges it once the set is gone.
  yield* repairKeys(user.id, removed.day)

  const [, deleted] = yield* atomically([
    miniRemovedKeysAdd.bindParams({ setId: entryId, userId: user.id }),
    miniSetDelete.bindParams({ id: entryId, userId: user.id }),
    miniNudgeReopen.bindParams({ id: removed.nudgeId, userId: user.id }),
    miniDaysRecompute.bindParams({ userId: user.id, day: removed.day }),
  ])

  // Taken back by another request in the moment between: it is gone either way.
  if (!deleted) return yield* new NotFound({ what: `Mini workout set ${entryId}` })
})

/** Marks a nudge as passed over, so its page stops asking. */
export const skipNudge = Effect.fn("skipNudge")(function* (nudgeId: number) {
  const user = yield* CurrentUser

  const skipped = yield* effect(miniNudgeSkip, { id: nudgeId, userId: user.id })

  if (!skipped) {
    const known = yield* effect(miniNudgeById, { id: nudgeId, userId: user.id })

    if (!known) return yield* new NotFound({ what: `Nudge ${nudgeId}` })
  }
})

// ---------------------------------------------------------------- push

/** This server's signing keys, made and kept the first time anything needs them. */
export const vapidKeys = Effect.gen(function* () {
  const kept = yield* effect(pushKeys)

  if (kept) return kept

  const made = yield* Effect.promise(generateVapidKeys)

  yield* effect(pushKeysAdd, made)

  return (yield* effect(pushKeys))!
})

/**
 * Turns nudges on in a browser. A browser already known moves to this account. `origin` is the
 * address the request came to, which the transport supplies (src/functions/api.ts, src/server/http.ts).
 */
export const subscribePush = Effect.fn("subscribePush")(function* (subscription: PushSubscriptionInput, origin: string) {
  const user = yield* CurrentUser
  const time = yield* Clock.currentTimeMillis

  yield* effect(pushSubscribe, {
    userId: user.id,
    endpoint: subscription.endpoint,
    p256dh: subscription.keys.p256dh,
    auth: subscription.keys.auth,
    origin,
    createdAt: time,
  })
})

export const unsubscribePush = Effect.fn("unsubscribePush")(function* (endpoint: string) {
  const user = yield* CurrentUser

  yield* effect(pushUnsubscribe, { endpoint, userId: user.id })
})

interface SubscriptionRow extends Subscription {
  readonly id: number
  readonly origin: string
}

/** A browser as it was when the push to it was prepared: moved to another account or signed up again, it no longer matches. */
interface SameSubscription {
  readonly id: number
  readonly userId: string
  readonly p256dh: string
  readonly auth: string
}

/** What came of pushing to a user's browsers. `cancelled`: how many were not posted, because the last check said not to. */
interface Delivery {
  readonly sent: number
  readonly failed: number
  readonly cancelled: number
}

/**
 * Sends one message to every browser of a user, forgetting the ones the push service says are
 * gone. The pushes are all encrypted and signed first. Then each is posted, one after another,
 * only after a last check made just before it, as late as it can be: that the browser still belongs to this user
 * with the same keys (it may have been signed in to another account meanwhile), and that
 * the push is still wanted (`lastCheck`). A subscription is only forgotten if it is still the one sent to.
 */
const pushToUser = Effect.fn("minis.pushToUser")(function* (
  userId: string,
  message: PushMessage,
  time: number,
  expiresAt?: number,
  /** The last check before each post: answers nothing when the browser is not this user's any more, or the push not wanted. */
  lastCheck: (subscription: SameSubscription) => Effect.Effect<{ readonly id: number } | null, SqlError, SqlClient.SqlClient> = (subscription) =>
    effect(pushSubscriptionSame, subscription),
) {
  const keys = yield* vapidKeys
  const subscriptions = yield* effect(pushSubscriptions, { userId })

  const same = ({ id, p256dh, auth }: SubscriptionRow): SameSubscription => ({ id, userId, p256dh, auth })

  const prepared = yield* Effect.forEach(
    subscriptions,
    (subscription) =>
      Effect.promise(
        (): Promise<PreparedPush | "gone" | "failed"> =>
          preparePush(subscription, message, keys, vapidSubject(subscription.origin), time, expiresAt).catch(() => "failed"),
      ).pipe(Effect.map((push) => ({ subscription, push }))),
    { concurrency: 4 },
  )

  const outcomes = yield* Effect.forEach(
    prepared,
    Effect.fnUntraced(function* ({ subscription, push }) {
      if (push === "gone") {
        yield* effect(pushSubscriptionForget, same(subscription))

        return "gone" as const
      }

      if (push === "failed") return "failed" as const

      // One query, the last thing before the post: the browser is still this user's, and the push still wanted.
      if ((yield* lastCheck(same(subscription))) === null) return "cancelled" as const

      const outcome: PushOutcome = yield* Effect.promise((): Promise<PushOutcome> => dispatchPush(push).catch(() => "failed"))

      if (outcome === "gone") yield* effect(pushSubscriptionForget, same(subscription))

      return outcome
    }),
    // One at a time, so each check comes after the post before it: a change made while one is
    // in flight stops the rest. A person has a browser or three, so this costs little.
    { concurrency: 1 },
  )

  return {
    sent: outcomes.filter((outcome) => outcome === "sent").length,
    failed: outcomes.filter((outcome) => outcome === "failed" || outcome === "gone").length,
    cancelled: outcomes.filter((outcome) => outcome === "cancelled").length,
  } satisfies Delivery
})

/** The least time between two test notifications from one account. */
const TEST_INTERVAL_MS = 30_000

/** Sends a notification now, to check nudges reach the phone. At most one every 30 seconds. */
export const testPush = Effect.fn("testPush")(function* () {
  const user = yield* CurrentUser
  const time = yield* Clock.currentTimeMillis
  const allowed = yield* effect(pushTestClaim, { userId: user.id, now: time, lastBefore: time - TEST_INTERVAL_MS })

  if (!allowed) return yield* new Invalid({ reason: "A test was just sent. Wait half a minute before sending another." })

  const { sent, failed } = yield* pushToUser(
    user.id,
    { title: "Nudges are on", body: "This is what a mini workout nudge looks like.", url: "/minis", tag: "mini-test" },
    time,
  )

  return { sent, failed }
})

// ---------------------------------------------------------------- the cron

export interface NudgeRun {
  readonly checked: number
  readonly sent: number
}

/**
 * Sends every nudge that is due at `time`, for every user with nudges on. A day's first nudge is
 * planned when its window opens; each one sent plans the next. What a nudge asks for is worked
 * out when it is sent, from what has been done so far, so a skipped nudge is made up later.
 */
export const runNudges = Effect.fn("runNudges")(function* (time: number, random: () => number = Math.random) {

  const users = yield* effect(miniNudgeUsers)

  let sent = 0

  for (const user of users) {
    const settings = parseSettings(user.miniSettings)

    if (!settings.nudges || !isTimeZone(settings.timeZone)) continue

    const outcome = yield* nudgeUser(user.id, time, random).pipe(
      Effect.catch((error) => Effect.as(Effect.logError("A mini workout nudge failed", error), false)),
    )

    if (outcome) sent += 1
  }

  return { checked: users.length, sent } satisfies NudgeRun
})

/** How soon to try again when no push service took a nudge. */
const FAILED_RETRY_MS = 10 * MINUTE

/** What a plan change needs the day to be, as the database sees it when it writes. */
type DayIs = "any" | "met" | "open"

/**
 * Sends the nudge due for one user, if there is one. Answers whether one was sent.
 *
 * A day's `next_nudge_at` is null until planned, 0 once nothing more will be sent (every target
 * done, or no time left for one), or when the next one is due. A run claims a due nudge by moving
 * that time on before it sends, and only a run holding the claim may plan the next one, so two
 * runs at once send one nudge, and a settings change made meanwhile (which plans the day again)
 * is never overwritten. Every one of those changes also needs the settings to be the ones this
 * run planned under (`revision`, read after the day and last week's review are settled), and
 * closing the day or recording a nudge needs the day to be as the database finds it then (done,
 * or not), so a run that read something since changed sends nothing. The same check, which also
 * needs the exercise asked for to be unfinished, is made again just before each push is posted.
 * However it was planned, no nudge goes sooner than the gap after the last one that reached the
 * user, on whatever day that was.
 */
const nudgeUser = Effect.fn("minis.nudgeUser")(function* (userId: string, time: number, random: () => number) {
  const before = yield* settingsOf(userId)

  // Nothing is kept for a day until its window is open, nor for a day that has ended (after a move west, say).
  if (!isTimeZone(before.settings.timeZone)) return false

  const start = localTime(before.settings.timeZone, time)

  if (!nudgesOpen(before.settings, start) || start.day < before.openFrom) return false

  // Settles the day and last week's review first, which may change the settings: plan under what they are after.
  const { row, stored } = yield* ensureDay(userId, start.day)
  const { settings, revision } = stored

  if (!isTimeZone(settings.timeZone)) return false

  const now = localTime(settings.timeZone, time)

  if (row.day !== now.day || now.day < stored.openFrom || !nudgesOpen(settings, now)) return false

  if (row.nextNudgeAt === 0 || (row.nextNudgeAt !== null && row.nextNudgeAt > time)) return false

  const targets = parseTargets(row.targets)
  const progress = dayProgress(targets, yield* entriesOn(userId, now.day, now.day))
  const minutesLeft = settings.endMinute - now.minute
  const gap = settings.gapMinutes * MINUTE
  const lastRun = time + lastRunWithin(minutesLeft) * MINUTE

  /** Moves the plan on from what this run read, unless someone else already has, the settings changed, or the day is not `state`. */
  const replace = (from: number | null, to: number | null, state: DayIs = "any") =>
    Effect.map(effect(miniDaysReplan, { userId, day: now.day, from, to, dayIs: state, revision }), (moved) => moved !== null)

  // The last nudge on any day: one sent just before midnight still keeps the gap after it.
  const last = yield* effect(miniNudgeLast, { userId })

  const earliest = last ? last.sentAt + gap : time

  if (isMet(progress)) {
    yield* replace(row.nextNudgeAt, 0, "met")

    return false
  }

  if (row.nextNudgeAt === null) {
    // Soon after the window opens, and never past the last run that can still send it.
    const delay = firstNudgeDelay(nudgesNeeded(targets, progress), minutesLeft, random)
    const due = Math.max(Math.min(time + delay * MINUTE, lastRun), earliest)

    if (due > lastRun) {
      yield* replace(null, 0)

      return false
    }

    if (due > time) {
      yield* replace(null, due)

      return false
    }
  } else if (earliest > time) {
    yield* replace(row.nextNudgeAt, earliest > lastRun ? 0 : earliest)

    return false
  }

  // The claim: until this run plans the next nudge, no other run sees one due. Its own value, so
  // nothing else could hold the same one.
  const claim = time + gap + (crypto.getRandomValues(new Uint32Array(1))[0]! % 1000)

  if (!(yield* replace(row.nextNudgeAt, claim))) return false

  const training = yield* effect(workoutOpenSince, { userId, since: time - WORKOUT_HOLD_MS })

  if (training) {
    yield* replace(claim, time + WORKOUT_RETRY_MS)

    return false
  }

  const ask = chooseNudge(targets, progress, minutesLeft, settings.gapMinutes, last?.exercise ?? null, random)

  if (ask === null) {
    // Done, as far as this run saw. If a set was taken back meanwhile, plan the day again instead.
    if (!(yield* replace(claim, 0, "met"))) yield* replace(claim, null)

    return false
  }

  // What the database checks to say this run may still send: it holds the claim, the settings are the ones it
  // planned under, the day is not done, neither is the exercise it asks for, and no workout has begun.
  const holds = {
    userId,
    day: now.day,
    claim,
    revision,
    exerciseKey: exerciseKey(ask.exercise),
    unit: ask.unit,
    target: ask.target,
    trainingSince: time - WORKOUT_HOLD_MS,
  }

  const nudge = yield* effect(miniNudgeAdd, { ...holds, exercise: ask.exercise, amount: ask.amount, sentAt: time })

  if (!nudge) {
    yield* replace(claim, null)

    return false
  }

  const message = nudgeMessage(ask, random)

  // Kept by the push service no longer than the window stays open: a nudge after it closes is no use.
  const delivery = yield* pushToUser(
    userId,
    { ...message, url: `/minis?nudge=${nudge.id}`, tag: `mini-${nudge.id}` },
    time,
    time + minutesLeft * MINUTE,
    (subscription) => effect(miniNudgeStillWanted, { ...subscription, ...holds }),
  )

  if (delivery.sent === 0) {
    // It reached no one: forget it, so it neither counts toward the gap nor waits to be answered.
    // Stopped by the last check, the day is planned again; turned away by the push service, it is tried again soon.
    yield* effect(miniNudgeDelete, { id: nudge.id })
    yield* replace(claim, delivery.cancelled > 0 ? null : time + FAILED_RETRY_MS)

    return false
  }

  // Planned as if this one is done. Until every target is, another check is planned, so a nudge
  // passed over or half done is made up later in the day.
  const needed = Math.max(1, nudgesNeeded(targets, afterAsk(progress, ask)))
  const delay = nextNudgeDelay(needed, minutesLeft, settings.gapMinutes, random)

  yield* replace(claim, delay === null ? 0 : time + delay * MINUTE)

  return true
})

/** Every day's totals for the coach, newest first, from `from` to `to`. */
export const miniHistory = Effect.fn("minis.miniHistory")(function* (from: string, to: string) {
  const minis = yield* getMinis(from, to)

  return {
    settings: minis.settings,
    days: minis.days
      .filter((day) => day.progress.some((item) => item.done > 0) || minis.entries.some((entry) => entry.day === day.day))
      .map((day) => ({ day: day.day, met: day.met, progress: day.progress }))
      .toReversed(),
    nudges: minis.nudges.map(({ day, exercise, unit, amount, status }) => ({ day, exercise, unit, amount, status })),
  }
})
