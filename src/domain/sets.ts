/**
 * What kind of set a logged set was, and what each kind counts toward. Both clients, the server's
 * queries and the progression rule follow these, so a warm-up is left out of the same things everywhere.
 *
 * - warmup: kept in the log only. It is in no total, chart, personal best or progression decision.
 * - working: a set the plan asks for.
 * - drop: lighter and straight after another set. Counts in totals, charts and bests, but it is extra to
 *   the plan's sets, so the progression rule does not read its lower weight as a miss.
 * - failure: a working set taken until no more reps were possible. Counts exactly as a working set.
 */
export const SET_TYPES = ["warmup", "working", "drop", "failure"] as const

export type SetType = (typeof SET_TYPES)[number]

/** `label` names the choice, `name` reads in a sentence, and `mark` stands in for the number of a set that is extra to the plan's. */
export const SET_TYPE_INFO: Record<SetType, { readonly label: string; readonly name: string; readonly mark: string | null }> = {
  warmup: { label: "Warm-up", name: "warm-up", mark: "W" },
  working: { label: "Working", name: "set", mark: null },
  drop: { label: "Drop", name: "drop set", mark: "D" },
  failure: { label: "Failure", name: "set to failure", mark: null },
}

/** The type is missing on sets a phone cached or queued before set types existed. Those are working sets. */
interface Typed {
  readonly type?: SetType | undefined
}

export const setTypeOf = (set: Typed): SetType => set.type ?? "working"

/** Whether a set counts in volume, set totals, progress charts and personal bests. */
export const countsInTotals = (set: Typed): boolean => setTypeOf(set) !== "warmup"

/** Whether a set is one of those the plan prescribes, which the progression rule judges. */
export const countsTowardPlan = (set: Typed): boolean => setTypeOf(set) === "working" || setTypeOf(set) === "failure"

/** The sets done of those the plan prescribes. */
export const plannedSetsDone = (sets: ReadonlyArray<Typed>): number => sets.filter(countsTowardPlan).length

/** How many sets count, and the weight lifted in them. */
export const totalsOf = (sets: ReadonlyArray<Typed & { readonly weight: number; readonly reps: number }>) => {
  const counted = sets.filter(countsInTotals)

  return { sets: counted.length, volume: counted.reduce((total, set) => total + set.weight * set.reps, 0) }
}

/** What each set shows in front of it: W for a warm-up, D for a drop set, and a number for the sets in between. */
export const setMarks = (sets: ReadonlyArray<Typed>): ReadonlyArray<string> => {
  let number = 0

  return sets.map((set) => SET_TYPE_INFO[setTypeOf(set)].mark ?? String(++number))
}

/** The type the next set starts as. Warm-ups come in a row; after anything else the next is a working set. */
export const nextSetType = (logged: SetType): SetType => (logged === "warmup" ? "warmup" : "working")

const WARMUP_REST_SECONDS = 60

/** How long to rest after a set: what the plan says, but at most a minute after a warm-up. */
export const restAfterSet = (type: SetType, restSeconds: number): number =>
  type === "warmup" ? Math.min(restSeconds, WARMUP_REST_SECONDS) : restSeconds
