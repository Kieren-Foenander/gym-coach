import { describe, expect, it } from "vitest"
import type { SetType } from "~/domain/sets"
import { describeSuperset, movedInDay, restAfterLogging, supersetsFromLinks, tidySupersets, trackTaps, withLink } from "~/domain/supersets"
import { estimateMinutes } from "~/format"

describe("superset numbers", () => {
  it("come from which exercises are linked to the one before", () => {
    expect(supersetsFromLinks([false, true, false, false, true, true])).toEqual([1, 1, null, 2, 2, 2])
    expect(supersetsFromLinks([false, false])).toEqual([null, null])
  })

  it("drop a superset of one, and split one whose exercises are no longer neighbours", () => {
    expect(tidySupersets([3, null, 3, 3])).toEqual([null, null, 1, 1])
    expect(tidySupersets([])).toEqual([])
  })

  it("join and part at one exercise, keeping the ones after it together", () => {
    expect(withLink([null, null, null], 1, true)).toEqual([1, 1, null])
    expect(withLink([null, 1, 1], 1, true)).toEqual([1, 1, 1])
    expect(withLink([1, 1, 1], 1, false)).toEqual([null, 1, 1])
    expect(withLink([1, 1, 2, 2], 2, true)).toEqual([1, 1, 1, 1])
  })
})

describe("moving an exercise in a day", () => {
  it("swaps two exercises on their own, and stops at the ends", () => {
    expect(movedInDay([null, null, null], 0, "down")).toEqual([1, 0, 2])
    expect(movedInDay([null, null], 0, "up")).toBeNull()
    expect(movedInDay([null, null], 1, "down")).toBeNull()
  })

  it("passes a whole superset at once", () => {
    expect(movedInDay([null, 1, 1], 0, "down")).toEqual([1, 2, 0])
    expect(movedInDay([1, 1, null], 2, "up")).toEqual([2, 0, 1])
  })

  it("swaps inside a superset, and moves all of it at its edge", () => {
    expect(movedInDay([1, 1, null], 0, "down")).toEqual([1, 0, 2])
    expect(movedInDay([1, 1, null], 1, "down")).toEqual([2, 0, 1])
    expect(movedInDay([1, 1, 2, 2], 2, "up")).toEqual([2, 3, 0, 1])
  })
})

describe("the rest after a set", () => {
  const at = (logged: number, restSeconds: number, superset: number | null = 1, planned = 3) => ({ logged, planned, restSeconds, superset })
  const rest = (exercises: ReadonlyArray<ReturnType<typeof at>>, index: number, type: SetType = "working") => restAfterLogging(exercises, index, type)

  it("is the exercise's own outside a superset", () => {
    expect(rest([at(0, 90, null), at(0, 60)], 0)).toBe(90)
  })

  it("waits for the round, then is the longest among them", () => {
    expect(rest([at(0, 60), at(0, 150)], 0)).toBe(0)
    expect(rest([at(1, 60), at(0, 150)], 1)).toBe(150)
    expect(rest([at(1, 150), at(1, 60), at(0, 60)], 1)).toBe(0)
    expect(rest([at(1, 150), at(1, 60), at(0, 60)], 2)).toBe(150)
  })

  it("does not wait for one that is done or was left behind", () => {
    expect(rest([at(2, 60), at(2, 90, 1, 2)], 0)).toBe(90)
    expect(rest([at(2, 60), at(0, 90)], 0)).toBe(90)
  })

  it("does not take a warm-up or a drop set for a round", () => {
    expect(rest([at(0, 150), at(0, 150)], 0, "warmup")).toBe(60)
    expect(rest([at(1, 150), at(0, 150)], 0, "drop")).toBe(0)
    expect(rest([at(1, 150), at(1, 150)], 1, "drop")).toBe(150)
  })
})

describe("what a superset shows", () => {
  it("says what comes after each exercise's set", () => {
    const day = [{ name: "Squat", superset: null }, { name: "Bench Press", superset: 1 }, { name: "Barbell Row", superset: 1 }, { name: "Plank" }]

    expect(day.map((_, index) => describeSuperset(day, index))).toEqual([null, "Superset A · then Barbell Row", "Superset A · then rest", null])
  })

  it("counts its rest once a round in the session length", () => {
    const alone = { sets: 4, restSeconds: 180 }

    expect(estimateMinutes([alone, alone])).toBe(30)
    expect(estimateMinutes([{ ...alone, superset: 1 }, { ...alone, superset: 1 }])).toBe(15)
  })
})

describe("sets tapped before earlier ones are saved", () => {
  const pair = (bench: number, row: number) => [
    { name: "Bench Press", superset: 1, planned: 3, logged: bench, restSeconds: 90 },
    { name: "Barbell Row", superset: 1, planned: 3, logged: row, restSeconds: 60 },
  ]

  it("rests after the round when both were tapped with neither saved, whichever is saved first", () => {
    const inOrder = trackTaps()
    const [bench, row] = [inOrder(pair(0, 0), 0, "working"), inOrder(pair(0, 0), 1, "working")]

    expect([bench.saved(), row.saved()]).toEqual([0, 90])

    const outOfOrder = trackTaps()
    const [slow, fast] = [outOfOrder(pair(0, 0), 0, "working"), outOfOrder(pair(0, 0), 1, "working")]

    // The slow one says nothing: ending the rest would be wrong by now.
    expect([fast.saved(), slow.saved()]).toEqual([90, null])
  })

  it("does not count a set twice once the workout shows it, and forgets one that was not saved", () => {
    const tapped = trackTaps()

    tapped(pair(0, 0), 0, "working")
    // Read again with the bench set in it, before its request is over.
    expect(tapped(pair(1, 0), 1, "working").saved()).toBe(90)

    const failing = trackTaps()

    failing(pair(0, 0), 0, "working").settled()
    expect(failing(pair(0, 0), 1, "working").saved()).toBe(0)
  })
})
