import { describe, expect, it } from "vitest"
import { shiftDay } from "~/domain/days"
import {
  describePace,
  emptyGoalForm,
  goalFormFor,
  goalPace,
  goalProgress,
  goalTitle,
  readGoalForm,
  readTime,
  type Goal,
  type GoalForm,
} from "~/domain/goals"

const START = "2026-03-02"

/** Noon on the day this many days after the goals here start. */
const at = (days: number) => new Date(`${shiftDay(START, days)}T12:00:00`).getTime()

const reading = (value: number, days: number) => ({ value, date: at(days) })

/** A squat from 100 to 140 over 100 days, unless told otherwise. */
const goal = (changes: Partial<Goal> = {}): Goal => ({
  id: 1,
  metric: "oneRepMax",
  direction: "up",
  exerciseName: "Squat",
  distance: null,
  target: 140,
  startDay: START,
  targetDay: shiftDay(START, 100),
  start: reading(100, -3),
  current: reading(100, -3),
  ...changes,
})

const stateAt = (changes: Partial<Goal>, days: number) => goalPace(goal(changes), shiftDay(START, days)).state

describe("goalProgress", () => {
  it("starts a lift from its best in the 90 days before, not an older one", () => {
    const readings = [reading(180, -91), reading(110, -80), reading(105, -2), reading(108, 5)]

    expect(goalProgress("oneRepMax", readings, at(0))).toEqual({ start: reading(110, -80), current: reading(110, -80) })
    expect(goalProgress("topSet", [...readings, reading(115, 9), reading(90, 12)], at(0)).current).toEqual(reading(115, 9))
  })

  it("takes the shortest time for cardio", () => {
    const readings = [reading(1700, -20), reading(1600, -10), reading(1650, 3), reading(1580, 8), reading(1900, 12)]

    expect(goalProgress("cardioTime", readings, at(0))).toEqual({ start: reading(1600, -10), current: reading(1580, 8) })
  })

  it("takes the latest measurement, even when it went the wrong way", () => {
    const readings = [reading(90, -30), reading(86, -1), reading(84, 10), reading(85, 20)]

    expect(goalProgress("weight", readings, at(0))).toEqual({ start: reading(86, -1), current: reading(85, 20) })
  })

  it("starts from the first reading after when there was none before", () => {
    expect(goalProgress("weight", [], at(0))).toEqual({ start: null, current: null })
    expect(goalProgress("oneRepMax", [reading(80, 4), reading(85, 9)], at(0))).toEqual({ start: reading(80, 4), current: reading(85, 9) })
  })
})

describe("goalPace", () => {
  it("expects a straight line from the start to the target", () => {
    expect(goalPace(goal({ current: reading(120, 48) }), shiftDay(START, 50))).toEqual({
      state: "onPace",
      done: 0.5,
      due: 0.5,
      expected: 120,
      daysLeft: 50,
    })
  })

  it("allows a tenth of the time as grace, and a week at most", () => {
    // 100 days: 7 days of grace, where a day is 0.4.
    expect(stateAt({}, 7)).toBe("onPace")
    expect(stateAt({}, 8)).toBe("behind")
    // 20 days: 2 days.
    expect(stateAt({ targetDay: shiftDay(START, 20) }, 2)).toBe("onPace")
    expect(stateAt({ targetDay: shiftDay(START, 20) }, 3)).toBe("behind")
  })

  it("works for a value that has to come down", () => {
    const run = { metric: "cardioTime", direction: "down", distance: 5, start: reading(1800, -1), target: 1500 } as const
    const cut = { metric: "weight", direction: "down", exerciseName: null, start: reading(90, -1), target: 80 } as const

    expect(stateAt({ ...run, current: reading(1650, 50) }, 50)).toBe("onPace")
    expect(stateAt({ ...run, current: reading(1750, 50) }, 50)).toBe("behind")
    expect(stateAt({ ...run, current: reading(1490, 50) }, 50)).toBe("reached")
    expect(stateAt({ ...cut, current: reading(85, 50) }, 50)).toBe("onPace")
    expect(stateAt({ ...cut, current: reading(92, 50) }, 50)).toBe("behind")
    expect(goalPace(goal({ ...cut, current: reading(92, 50) }), shiftDay(START, 50)).done).toBe(0)
  })

  it("lets bodyweight go up as well", () => {
    const bulk = { metric: "weight", direction: "up", exerciseName: null, start: reading(70, -1), target: 75 } as const

    expect(stateAt({ ...bulk, current: reading(72.5, 50) }, 50)).toBe("onPace")
    expect(stateAt({ ...bulk, current: reading(75, 50) }, 50)).toBe("reached")
  })

  it("keeps the way it goes when it starts past the target, and never calls it done on the way back", () => {
    const passed = { metric: "weight", direction: "down", exerciseName: null, target: 80, start: reading(79, 3) } as const

    expect(stateAt({ ...passed, current: reading(79, 3) }, 5)).toBe("reached")
    expect(goalPace(goal({ ...passed, current: reading(84, 50) }), shiftDay(START, 50))).toMatchObject({ state: "behind", done: 0, expected: 80 })
  })

  it("draws the line from the first reading when that came after the goal was set", () => {
    const late = { start: reading(100, 40), current: reading(100, 40) }

    expect(goalPace(goal(late), shiftDay(START, 40))).toMatchObject({ state: "onPace", due: 0, expected: 100 })
    expect(goalPace(goal(late), shiftDay(START, 70))).toMatchObject({ state: "behind", due: 0.5, expected: 120 })
  })

  it("is reached on or after the date, and missed only once the date has passed", () => {
    expect(stateAt({ current: reading(138, 98) }, 100)).toBe("onPace")
    expect(stateAt({ current: reading(138, 98) }, 101)).toBe("missed")
    expect(stateAt({ current: reading(140, 98) }, 101)).toBe("reached")
  })

  it("waits while nothing is logged, until the date passes", () => {
    const empty = { start: null, current: null }

    expect(stateAt(empty, 60)).toBe("waiting")
    expect(stateAt(empty, 101)).toBe("missed")
  })
})

describe("the words for a goal", () => {
  it("names what it is about", () => {
    expect(goalTitle(goal(), "kg")).toBe("Squat · estimated 1RM")
    expect(goalTitle(goal({ metric: "topSet" }), "kg")).toBe("Squat · heaviest set")
    expect(goalTitle(goal({ metric: "cardioTime", exerciseName: "Outdoor Run", distance: 5 }), "lb")).toBe("Outdoor Run · 5 mi")
    expect(goalTitle(goal({ metric: "weight", exerciseName: null }), "kg")).toBe("Bodyweight")
  })

  it("says what was expected when it is behind", () => {
    const describeAt = (item: Goal, days: number) => describePace(item, goalPace(item, shiftDay(START, days)), "kg")

    expect(describeAt(goal(), 50)).toBe("Behind · 120 kg expected by now · 7 weeks left")
    expect(describeAt(goal(), 0)).toBe("On pace · 14 weeks left")
    expect(describeAt(goal({ current: reading(139, 90) }), 99)).toBe("On pace · 1 day left")
    expect(describeAt(goal({ metric: "cardioTime", direction: "down", distance: 5, start: reading(1800, 0), current: reading(1800, 0), target: 1500 }), 50)).toBe(
      "Behind · 27:30 expected by now · 7 weeks left",
    )
  })
})

describe("the goal form", () => {
  it("reads times as minutes, minutes and seconds, or with hours", () => {
    expect(["25", "24:30", "1:45:00", " 5:5 "].map(readTime)).toEqual([1500, 1470, 6300, 305])
    expect(["", "0", "24:75", "fast", "1:2:3:4", "-5"].map(readTime)).toEqual([null, null, null, null, null, null])
  })

  it("starts twelve weeks out and reads what was typed", () => {
    const form = emptyGoalForm(START)

    expect(form.targetDay).toBe(shiftDay(START, 84))
    expect(readGoalForm({ ...form, exercise: "Squat", target: "142,5" }, START)).toEqual({
      goal: { metric: "oneRepMax", exercise: "Squat", target: 142.5, targetDay: shiftDay(START, 84) },
    })
    expect(readGoalForm({ ...form, metric: "cardioTime", exercise: "Outdoor Run", distance: "10", target: "50:00" }, START)).toEqual({
      goal: { metric: "cardioTime", exercise: "Outdoor Run", distance: 10, target: 3000, targetDay: shiftDay(START, 84) },
    })
    expect(readGoalForm({ ...form, metric: "waist", direction: "down", target: "80" }, START)).toEqual({
      goal: { metric: "waist", direction: "down", target: 80, targetDay: shiftDay(START, 84) },
    })
  })

  it("says what to fix", () => {
    const form = { ...emptyGoalForm(START), exercise: "Squat", target: "140" }

    const broken: ReadonlyArray<Partial<GoalForm>> = [
      { exercise: "" },
      { target: "0" },
      { target: "" },
      { targetDay: START },
      { targetDay: "2026-02-30" },
      { metric: "waist", target: "80" },
      { metric: "cardioTime", target: "x" },
      { metric: "cardioTime", target: "25", distance: "" },
    ]

    for (const change of broken) {
      expect(readGoalForm({ ...form, ...change }, START), JSON.stringify(change)).toHaveProperty("problem")
    }
  })

  it("opens a goal as it would be typed", () => {
    const item = goal({ metric: "cardioTime", exerciseName: "Outdoor Run", distance: 5, target: 1470 })
    const form = goalFormFor(item)

    expect(form).toMatchObject({ target: "24:30", distance: "5" })
    expect(readGoalForm(form, START)).toHaveProperty("goal.target", 1470)
  })
})
