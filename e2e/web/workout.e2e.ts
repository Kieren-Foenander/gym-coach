import { describe } from "@e2e-dev/web"
import { PLAN_TEMPLATES } from "../../src/domain/templates"
import { EXERCISE_STATES } from "../../src/domain/focus"
import { CHOICE_STATES, DAY_STATES } from "../../src/domain/test-ids"
import { expect, test, testIds } from "./support"

const template = PLAN_TEMPLATES[0]!
const firstExercise = template.plan.days[0]!.exercises[0]!.exercise
const secondExercise = template.plan.days[0]!.exercises[1]!.exercise

describe("a workout", { requires: ["browser"] }, () => {
  test("starts a plan, logs a set, finishes, and the day counts toward the streak", { tags: ["smoke"] }, async ({ screen }) => {
    await screen.getByTestId(testIds.nav.tab("plan")).tap()
    await screen.getByTestId(testIds.plan.template(template.id)).tap()
    // The templates go once the plan is saved; going to Today before that would find no plan.
    await expect(screen.getByTestId(testIds.plan.template(template.id))).toHaveCount(0)

    await screen.getByTestId(testIds.nav.tab("today")).tap()
    await screen.getByTestId(testIds.today.startNextWorkout).tap()

    const card = screen.getByTestId(testIds.workout.exercise(firstExercise))

    await card.getByTestId(testIds.workout.weight).getByTestId(testIds.stepper.input).fill("60")
    await card.getByTestId(testIds.workout.reps).getByTestId(testIds.stepper.input).fill("5")
    await card.getByTestId(testIds.workout.logSet).tap()
    await expect(card.getByTestId(testIds.workout.set(1))).toBeVisible()

    await screen.getByTestId(testIds.workout.finish).tap()
    await expect(screen.getByTestId(testIds.workout.summary)).toBeVisible()
    await expect(screen.getByTestId(testIds.workout.summarySets)).toHaveAttribute("data-value", "1")

    await screen.getByTestId(testIds.workout.done).tap()
    await expect(screen.getByTestId(testIds.today.workoutsThisWeek)).toHaveAttribute("data-value", "1")
    await expect(screen.getByTestId(testIds.today.weekDay(Date.now()))).toHaveAttribute("data-state", DAY_STATES.counted)

    await screen.getByTestId(testIds.today.weekCard).tap()
    await expect(screen.getByTestId(testIds.calendar.day(Date.now()))).toHaveAttribute("data-state", DAY_STATES.counted)
  })

  test("moves on past an unfinished exercise, corrects a set and cuts the rest short", async ({ screen }) => {
    await screen.getByTestId(testIds.nav.tab("plan")).tap()
    await screen.getByTestId(testIds.plan.template(template.id)).tap()
    await expect(screen.getByTestId(testIds.plan.template(template.id))).toHaveCount(0)
    await screen.getByTestId(testIds.nav.tab("today")).tap()
    await screen.getByTestId(testIds.today.startNextWorkout).tap()

    const first = screen.getByTestId(testIds.workout.exercise(firstExercise))
    const second = screen.getByTestId(testIds.workout.exercise(secondExercise))

    await first.getByTestId(testIds.workout.weight).getByTestId(testIds.stepper.input).fill("40")
    await first.getByTestId(testIds.workout.logSet).tap()
    await expect(first).toHaveAttribute("data-state", EXERCISE_STATES.current)

    // A set on the next exercise leaves the first one's other sets skipped.
    await second.getByTestId(testIds.workout.weight).getByTestId(testIds.stepper.input).fill("20")
    await second.getByTestId(testIds.workout.logSet).tap()
    await expect(first).toHaveAttribute("data-state", EXERCISE_STATES.skipped)
    await expect(second).toHaveAttribute("data-state", EXERCISE_STATES.current)

    const rest = screen.getByTestId(testIds.workout.rest)

    await expect(rest).toBeVisible()
    const before = Number(await rest.getAttribute("data-value"))

    await screen.getByTestId(testIds.workout.restLess).tap()
    await expect.poll(async () => Number(await rest.getAttribute("data-value"))).toBeLessThanOrEqual(before - 29)

    // Minimised, the timer keeps counting in a strip along the bottom, and a tap brings it back.
    await screen.getByTestId(testIds.workout.restMinimise).tap()
    await expect(rest).toHaveAttribute("data-state", "minimised")
    await expect(screen.getByTestId(testIds.workout.restLess)).not.toBeVisible()
    await screen.getByTestId(testIds.workout.restExpand).tap()
    await expect(rest).toHaveAttribute("data-state", "open")
    await expect(screen.getByTestId(testIds.workout.restLess)).toBeVisible()

    const set = second.getByTestId(testIds.workout.set(1))

    await set.getByTestId(testIds.workout.editSet).tap()
    await second.getByTestId(testIds.workout.reps).getByTestId(testIds.stepper.input).fill("3")
    await second.getByTestId(testIds.workout.addSetNote).tap()
    await second.getByTestId(testIds.workout.setNote).fill("Grip slipped")
    await second.getByTestId(testIds.workout.saveSet).tap()
    await expect(second.getByTestId(testIds.workout.saveSet)).toHaveCount(0)
    await expect(second.getByTestId(testIds.workout.set(1))).toBeVisible()
  })

  test("logs warm-ups apart from the sets the plan asks for", async ({ screen }) => {
    await screen.getByTestId(testIds.nav.tab("plan")).tap()
    await screen.getByTestId(testIds.plan.template(template.id)).tap()
    await expect(screen.getByTestId(testIds.plan.template(template.id))).toHaveCount(0)
    await screen.getByTestId(testIds.nav.tab("today")).tap()
    await screen.getByTestId(testIds.today.startNextWorkout).tap()

    const card = screen.getByTestId(testIds.workout.exercise(firstExercise))
    const weight = card.getByTestId(testIds.workout.weight).getByTestId(testIds.stepper.input)

    await weight.fill("60")
    await card.getByTestId(testIds.workout.setType("warmup")).tap()
    await weight.fill("20")
    await card.getByTestId(testIds.workout.logSet).tap()
    await expect(card.getByTestId(testIds.workout.set(1))).toHaveAttribute("data-state", "warmup")

    // The next set starts as another warm-up until a working set is picked.
    await expect(card.getByTestId(testIds.workout.setType("warmup"))).toHaveAttribute("data-state", CHOICE_STATES.selected)

    // The guide still builds up to the working weight, not to the warm-up just logged.
    await card.getByTestId(testIds.workout.openLoadingGuide).tap()
    await expect(screen.getByTestId(testIds.workout.loadingGuide)).toHaveAttribute("data-value", "60")
    await screen.getByTestId(testIds.sheet.close).tap()
    await expect(screen.getByTestId(testIds.workout.loadingGuide)).toHaveCount(0)

    await card.getByTestId(testIds.workout.setType("working")).tap()
    await expect(weight).toHaveValue("60")
    await card.getByTestId(testIds.workout.logSet).tap()
    await expect(card.getByTestId(testIds.workout.set(2))).toHaveAttribute("data-state", "working")

    // A set logged as the wrong kind can be changed.
    await card.getByTestId(testIds.workout.set(2)).getByTestId(testIds.workout.editSet).tap()
    await card.getByTestId(testIds.workout.setType("failure")).tap()
    await card.getByTestId(testIds.workout.saveSet).tap()
    await expect(card.getByTestId(testIds.workout.set(2))).toHaveAttribute("data-state", "failure")

    await screen.getByTestId(testIds.workout.finish).tap()
    await expect(screen.getByTestId(testIds.workout.summarySets)).toHaveAttribute("data-value", "1")
  })

  test("supersets two planned exercises and takes turns between them, resting after the round", async ({ screen }) => {
    await screen.getByTestId(testIds.nav.tab("plan")).tap()
    await screen.getByTestId(testIds.plan.template(template.id)).tap()
    await expect(screen.getByTestId(testIds.plan.template(template.id))).toHaveCount(0)

    // An exercise can be on more than one day; the first is on the first day.
    const planned = screen.getByTestId(testIds.plan.exercise(secondExercise)).first()

    await planned.tap()
    await screen.getByTestId(testIds.plan.supersetSwitch).tap()
    await screen.getByTestId(testIds.plan.saveExercise).tap()
    await expect(planned.getByTestId(testIds.plan.superset)).toHaveAttribute("data-value", "1")

    await screen.getByTestId(testIds.nav.tab("today")).tap()
    await screen.getByTestId(testIds.today.startNextWorkout).tap()

    const first = screen.getByTestId(testIds.workout.exercise(firstExercise))
    const second = screen.getByTestId(testIds.workout.exercise(secondExercise))

    await expect(first.getByTestId(testIds.workout.superset)).toHaveAttribute("data-value", "1")
    await first.getByTestId(testIds.workout.logSet).tap()
    await expect(second).toHaveAttribute("data-state", EXERCISE_STATES.current)
    await expect(screen.getByTestId(testIds.workout.rest)).toHaveCount(0)

    await second.getByTestId(testIds.workout.logSet).tap()
    await expect(first).toHaveAttribute("data-state", EXERCISE_STATES.current)
    await expect(screen.getByTestId(testIds.workout.rest)).toBeVisible()
  })

  test("rests after a round whose second set was tapped before the first was saved", async ({ browser, screen }) => {
    await screen.getByTestId(testIds.nav.tab("plan")).tap()
    await screen.getByTestId(testIds.plan.template(template.id)).tap()
    await expect(screen.getByTestId(testIds.plan.template(template.id))).toHaveCount(0)

    const planned = screen.getByTestId(testIds.plan.exercise(secondExercise)).first()

    await planned.tap()
    await screen.getByTestId(testIds.plan.supersetSwitch).tap()
    await screen.getByTestId(testIds.plan.saveExercise).tap()
    await expect(planned.getByTestId(testIds.plan.superset)).toHaveAttribute("data-value", "1")
    await screen.getByTestId(testIds.nav.tab("today")).tap()
    await screen.getByTestId(testIds.today.startNextWorkout).tap()

    const first = screen.getByTestId(testIds.workout.exercise(firstExercise))
    const second = screen.getByTestId(testIds.workout.exercise(secondExercise))

    await expect(first.getByTestId(testIds.workout.logSet)).toBeEnabled()

    // The first set to be sent is on a slow connection: it waits until the second one is saved.
    let release = () => {}

    const released = new Promise<void>((resolve) => {
      release = resolve
    })

    let held = false

    await browser.route(/_serverFn/, async (route) => {
      if (!held && route.request.method === "POST" && (route.request.postData ?? "").includes("reps")) {
        held = true
        await released
      }

      await route.fallback()
    })

    await first.getByTestId(testIds.workout.logSet).tap()
    await second.getByTestId(testIds.workout.logSet).tap()
    await expect(second.getByTestId(testIds.workout.set(1))).toBeVisible()
    await expect(first.getByTestId(testIds.workout.set(1))).toHaveCount(0)
    await expect(screen.getByTestId(testIds.workout.rest)).toBeVisible()

    // The first set arriving late does not end the rest.
    release()
    await expect(first.getByTestId(testIds.workout.set(1))).toBeVisible()
    await expect(screen.getByTestId(testIds.workout.rest)).toBeVisible()
  })

  test("an open workout with nothing logged leaves no trace", async ({ screen }) => {
    await screen.getByTestId(testIds.today.startOpenWorkout).tap()
    await screen.getByTestId(testIds.workout.finish).tap()

    await expect(screen.getByTestId(testIds.today.weekCard)).toBeVisible()
    await expect(screen.getByTestId(testIds.today.workoutsThisWeek)).toHaveAttribute("data-value", "0")
  })
})
