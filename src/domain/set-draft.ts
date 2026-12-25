import { formatWeight } from "./progression"
import { countsTowardPlan, nextSetType, plannedSetsDone, setTypeOf, type SetType } from "./sets"

/**
 * What the form for logging a set holds, in both clients: the set being changed, or else a guess at
 * the next one. Numbers are kept as text, because that is what someone is typing.
 */
export interface SetDraft {
  readonly type: SetType
  readonly weight: string
  readonly reps: string
  readonly minutes: string
  readonly distance: string
  readonly effort: number | null
  readonly note: string
}

interface DoneSet {
  /** Missing on sets a phone cached before set types existed. */
  readonly type?: SetType | undefined
  readonly weight: number
  readonly reps: number
  readonly durationSeconds: number | null
  readonly distance: number | null
}

interface DraftExercise {
  readonly target: { readonly targetWeight: number | null; readonly repMin: number } | null
  readonly sets: ReadonlyArray<DoneSet>
  readonly previous: ReadonlyArray<DoneSet>
}

/**
 * A guess at the next set. A working set starts from the last working set, never from a warm-up or a drop
 * set, whose weights are lighter; another warm-up starts from the warm-up before it.
 */
export const nextSetDraft = ({ target, sets, previous }: DraftExercise, type?: SetType): SetDraft => {
  const latest = sets.at(-1)
  const next = type ?? (latest ? nextSetType(setTypeOf(latest)) : "working")
  const last = next === "warmup" ? latest : sets.findLast(countsTowardPlan)
  const before = previous.filter(countsTowardPlan)
  const done = plannedSetsDone(sets)
  const lastEffort = last ?? before[done] ?? before[0]

  return {
    type: next,
    weight: formatWeight(last?.weight ?? target?.targetWeight ?? before[0]?.weight ?? 0),
    reps: String(last?.reps ?? before[done]?.reps ?? target?.repMin ?? 8),
    minutes: formatWeight((lastEffort?.durationSeconds ?? 1200) / 60),
    distance: formatWeight(lastEffort?.distance ?? 0),
    effort: null,
    note: "",
  }
}

export const draftOf = (set: DoneSet & { readonly rpe: number | null; readonly note: string }): SetDraft => ({
  type: setTypeOf(set),
  weight: formatWeight(set.weight),
  reps: String(set.reps),
  minutes: formatWeight((set.durationSeconds ?? 0) / 60),
  distance: formatWeight(set.distance ?? 0),
  effort: set.rpe,
  note: set.note,
})

/** The form right after its set was logged. The numbers stay for the next set, except after a drop set, which goes back to the working weight. */
export const draftAfterLogging = (draft: SetDraft, exercise: DraftExercise): SetDraft =>
  draft.type === "drop"
    ? nextSetDraft(exercise, "working")
    : { ...draft, type: nextSetType(draft.type), effort: null, note: "" }

/** The form for a new set with another type picked. Leaving the warm-ups brings the working weight back. */
export const draftWithType = (draft: SetDraft, type: SetType, exercise: DraftExercise): SetDraft =>
  draft.type === "warmup" && type !== "warmup"
    ? { ...nextSetDraft(exercise, type), effort: draft.effort, note: draft.note }
    : { ...draft, type }
