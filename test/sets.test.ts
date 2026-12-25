import { describe, expect, it } from "vitest"
import { draftAfterLogging, draftWithType, nextSetDraft, workingWeight } from "~/domain/set-draft"
import { plannedSetsDone, restAfterSet, setMarks, totalsOf, type SetType } from "~/domain/sets"
import { formatTypedSet } from "~/format"

const set = (type: SetType | undefined, weight: number, reps: number) => ({ type, weight, reps, durationSeconds: null, distance: null })
const target = { targetWeight: 80, repMin: 6 }

describe("what each kind of set counts toward", () => {
  const sets = [set("warmup", 40, 10), set("working", 80, 8), set("drop", 60, 10), set("failure", 80, 6)]

  it("leaves warm-ups out of the totals and keeps everything else", () => {
    expect(totalsOf(sets)).toEqual({ sets: 3, volume: 80 * 8 + 60 * 10 + 80 * 6 })
  })

  it("counts working sets and sets to failure toward the plan", () => {
    expect(plannedSetsDone(sets)).toBe(2)
  })

  it("numbers the plan's sets and marks the others", () => {
    expect(setMarks(sets)).toEqual(["W", "1", "D", "2"])
  })

  it("reads a set with no type as a working set", () => {
    expect(totalsOf([set(undefined, 50, 10)])).toEqual({ sets: 1, volume: 500 })
    expect(setMarks([set(undefined, 50, 10)])).toEqual(["1"])
    expect(formatTypedSet(set(undefined, 50, 10), "kg")).toBe("50×10")
  })

  it("rests at most a minute after a warm-up", () => {
    expect(restAfterSet("warmup", 180)).toBe(60)
    expect(restAfterSet("warmup", 45)).toBe(45)
    expect(restAfterSet("working", 180)).toBe(180)
    expect(restAfterSet("drop", 180)).toBe(180)
  })
})

describe("the form for the next set", () => {
  const fresh = { target, sets: [], previous: [] }

  it("starts as a working set at the target weight", () => {
    expect(nextSetDraft(fresh)).toMatchObject({ type: "working", weight: "80", reps: "6" })
  })

  it("stays on warm-ups after one, then goes back to the working weight", () => {
    const warming = { ...draftWithType(nextSetDraft(fresh), "warmup", fresh), weight: "40", reps: "10" }
    const next = draftAfterLogging(warming, fresh)

    expect(next).toMatchObject({ type: "warmup", weight: "40" })
    expect(draftWithType(next, "working", fresh)).toMatchObject({ type: "working", weight: "80", reps: "6" })
  })

  it("knows the working weight while it holds a warm-up or a drop set, logged or not", () => {
    const typed = { ...nextSetDraft(fresh), weight: "85" }
    const warming = { ...draftWithType(typed, "warmup", fresh), weight: "40" }
    const logged = draftAfterLogging(warming, { ...fresh, sets: [set("warmup", 40, 10)] })

    expect([typed, warming, logged].map((draft) => workingWeight(draft, fresh))).toEqual(["85", "85", "85"])
    expect(draftWithType(logged, "working", fresh)).toMatchObject({ type: "working", weight: "85" })
    expect(workingWeight({ ...draftWithType(typed, "drop", fresh), weight: "60" }, fresh)).toBe("85")
  })

  it("takes the working weight from the plan, or last time, when the workout is opened again after a warm-up", () => {
    const planned = { target, sets: [set("warmup", 40, 10)], previous: [] }
    const unplanned = { target: null, sets: [set("warmup", 40, 10)], previous: [set("working", 70, 9)] }

    expect(workingWeight(nextSetDraft(planned), planned)).toBe("80")
    expect(workingWeight(nextSetDraft(unplanned), unplanned)).toBe("70")
  })

  it("never takes its weight from a warm-up or a drop set", () => {
    const exercise = { target, sets: [set("warmup", 40, 10), set("working", 82.5, 7), set("drop", 60, 12)], previous: [] }

    expect(nextSetDraft(exercise)).toMatchObject({ type: "working", weight: "82.5", reps: "7" })
    expect(draftAfterLogging({ ...nextSetDraft(exercise), type: "drop", weight: "60" }, exercise)).toMatchObject({ type: "working", weight: "82.5" })
  })

  it("carries on from the last warm-up when the workout is opened again part-way through them", () => {
    expect(nextSetDraft({ target, sets: [set("warmup", 40, 10)], previous: [] })).toMatchObject({ type: "warmup", weight: "40" })
  })

  it("guesses reps from the same set last time, skipping its drop sets", () => {
    const exercise = {
      target: null,
      sets: [set("warmup", 40, 10)],
      previous: [set("working", 70, 9), set("drop", 50, 15), set("working", 70, 8)],
    }

    expect(nextSetDraft(exercise, "working")).toMatchObject({ weight: "70", reps: "9" })
  })
})
