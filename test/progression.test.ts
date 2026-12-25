import { describe, expect, it } from "vitest"
import { evaluateProgression, heaviestSet, roundToIncrement, type ProgressionTarget } from "~/domain/progression"

const target = (overrides: Partial<ProgressionTarget> = {}): ProgressionTarget => ({
  sets: 3,
  repMin: 8,
  repMax: 12,
  targetWeight: 60,
  increment: 2.5,
  missStreak: 0,
  ...overrides,
})

const sets = (weight: number, ...reps: number[]) => reps.map((r) => ({ weight, reps: r }))

describe("evaluateProgression", () => {
  it("does nothing when no sets were logged", () => {
    expect(evaluateProgression(target(), [])).toEqual({ kind: "none" })
  })

  it("sets the starting weight from the first session", () => {
    const decision = evaluateProgression(target({ targetWeight: null }), [
      { weight: 40, reps: 10 },
      { weight: 45, reps: 8 },
    ])

    expect(decision).toMatchObject({ kind: "set", newWeight: 45 })
  })

  it("adds an increment when every set reaches the top of the range", () => {
    expect(evaluateProgression(target(), sets(60, 12, 12, 12))).toMatchObject({ kind: "increase", newWeight: 62.5 })
  })

  it("writes the reason in the user's unit", () => {
    expect(evaluateProgression(target({ increment: 5 }), sets(60, 12, 12, 12), "lb")).toMatchObject({
      reason: "Hit 3×12 at 60 lb, so the target goes up to 65 lb",
    })
  })

  it("holds when a set falls short of the top of the range", () => {
    expect(evaluateProgression(target(), sets(60, 12, 11, 10))).toEqual({ kind: "hold", missStreak: 0 })
  })

  it("holds when fewer sets than prescribed were done", () => {
    expect(evaluateProgression(target(), sets(60, 12, 12))).toEqual({ kind: "hold", missStreak: 0 })
  })

  it("does not increase when the sets were done below the target weight", () => {
    expect(evaluateProgression(target(), sets(55, 12, 12, 12))).toEqual({ kind: "hold", missStreak: 1 })
  })

  it("counts a first bad session without changing the weight", () => {
    expect(evaluateProgression(target(), sets(60, 7, 6, 5))).toEqual({ kind: "hold", missStreak: 1 })
  })

  it("deloads 10% after two bad sessions in a row", () => {
    expect(evaluateProgression(target({ missStreak: 1 }), sets(60, 7, 6, 5))).toMatchObject({
      kind: "decrease",
      newWeight: 55,
      missStreak: 0,
    })
  })

  it.each([
    [12.5, 2.5, 10],
    [10, 2.5, 7.5],
    [5, 2.5, 2.5],
    [25, 5, 20],
    // Between steps, it drops to the step below rather than up to the nearest one.
    [9, 5, 5],
  ])("deloads a light weight by a step when a tenth of it is less than one: %s in steps of %s to %s", (targetWeight, increment, newWeight) => {
    expect(evaluateProgression(target({ targetWeight, increment, missStreak: 1 }), sets(targetWeight, 7, 6, 5))).toMatchObject({
      kind: "decrease",
      newWeight,
      missStreak: 0,
    })
  })

  it("never deloads to no weight at all", () => {
    expect(evaluateProgression(target({ targetWeight: 2.5, missStreak: 1 }), sets(2.5, 7, 6, 5))).toEqual({ kind: "hold", missStreak: 0 })
    expect(evaluateProgression(target({ targetWeight: 1, missStreak: 1 }), sets(1, 7, 6, 5))).toEqual({ kind: "hold", missStreak: 0 })
  })

  it("does not take the starting weight from a set where no rep went up", () => {
    const first = target({ targetWeight: null })

    expect(evaluateProgression(first, [...sets(40, 10), ...sets(60, 0)])).toMatchObject({ kind: "set", newWeight: 40 })
    expect(evaluateProgression(first, sets(60, 0))).toEqual({ kind: "hold", missStreak: 0 })
  })

  it("clears the miss streak after a session inside the range", () => {
    expect(evaluateProgression(target({ missStreak: 1 }), sets(60, 10, 9, 8))).toEqual({ kind: "hold", missStreak: 0 })
  })

  it("leaves bodyweight exercises (no increment) alone", () => {
    expect(evaluateProgression(target({ targetWeight: 0, increment: 0 }), sets(0, 12, 12, 12))).toEqual({
      kind: "hold",
      missStreak: 0,
    })
  })
})

describe("set types and the progression rule", () => {
  const warmups = [
    { weight: 20, reps: 10, type: "warmup" as const },
    { weight: 40, reps: 5, type: "warmup" as const },
  ]

  it("raises the weight when warm-ups came before a full set of working sets", () => {
    expect(evaluateProgression(target(), [...warmups, ...sets(60, 12, 12, 12)])).toMatchObject({ kind: "increase", newWeight: 62.5 })
  })

  it("never counts warm-ups as misses or as sets done", () => {
    expect(evaluateProgression(target({ missStreak: 1 }), [...warmups, ...sets(60, 10, 10, 10)])).toEqual({ kind: "hold", missStreak: 0 })
    expect(evaluateProgression(target(), [{ weight: 60, reps: 12, type: "warmup" }, ...sets(60, 12, 12)])).toEqual({ kind: "hold", missStreak: 0 })
  })

  it("does nothing after a session of warm-ups only", () => {
    expect(evaluateProgression(target({ targetWeight: null }), warmups)).toEqual({ kind: "none" })
    expect(evaluateProgression(target({ missStreak: 1 }), warmups)).toEqual({ kind: "none" })
  })

  it("leaves drop sets out, wherever they come", () => {
    const drop = { weight: 40, reps: 15, type: "drop" as const }

    expect(evaluateProgression(target(), [...sets(60, 12), drop, ...sets(60, 12), drop, ...sets(60, 12)])).toMatchObject({ kind: "increase" })
  })

  it("judges a set to failure as a working set", () => {
    const failed = [{ weight: 60, reps: 6, type: "failure" as const }, { weight: 60, reps: 5, type: "failure" as const }]

    expect(evaluateProgression(target({ missStreak: 1 }), [...sets(60, 8), ...failed])).toMatchObject({ kind: "decrease" })
  })
})

describe("roundToIncrement", () => {
  it("rounds to the nearest plate jump", () => {
    expect(roundToIncrement(54, 2.5)).toBe(55)
    expect(roundToIncrement(91.8, 5)).toBe(90)
  })
})

describe("heaviestSet", () => {
  it("picks the heaviest weight, then the most reps at it", () => {
    const sessions = [
      { topWeight: 60, topReps: 12 },
      { topWeight: 80, topReps: 3 },
      { topWeight: 80, topReps: 5 },
      { topWeight: 50, topReps: 10 },
    ]

    expect(heaviestSet(sessions)).toEqual({ topWeight: 80, topReps: 5 })
  })

  it("returns nothing for no sessions", () => {
    expect(heaviestSet([])).toBeUndefined()
  })
})
