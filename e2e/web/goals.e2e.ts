import { describe } from "@e2e-dev/web"
import { Schema } from "effect"
import { GOAL_STATES } from "../../src/domain/goals"
import { CHOICE_STATES } from "../../src/domain/test-ids"
import { callsAs, expect, test, testIds } from "./support"

/** Goals: setting one, seeing it on Today, reaching it, and moving the target. */

const Goals = Schema.NonEmptyArray(Schema.Struct({ id: Schema.Number }))

describe("goals", { requires: ["browser"] }, () => {
  test("sets a bodyweight goal, shows it on Today, reaches it, and moves the target", { tags: ["smoke"] }, async ({ app, screen, person }) => {
    const call = await callsAs(app.baseUrl, person)

    await call("logMeasurement", { kind: "weight", value: 90 })

    await screen.getByTestId(testIds.today.goalCard).tap()
    await screen.getByTestId(testIds.goals.add).tap()
    await screen.getByTestId(testIds.goals.metric("weight")).tap()
    await screen.getByTestId(testIds.goals.direction("down")).tap()
    await screen.getByTestId(testIds.goals.target).fill("80")
    await screen.getByTestId(testIds.goals.weeks(8)).tap()
    await screen.getByTestId(testIds.goals.save).tap()
    // The sheet closes once it is saved.
    await expect(screen.getByTestId(testIds.goals.save)).toHaveCount(0)

    const [{ id }] = Schema.decodeUnknownSync(Goals)(await call("getGoals", {}))
    const goal = screen.getByTestId(testIds.goals.goal(id))

    await expect(goal).toHaveAttribute("data-state", GOAL_STATES.onPace)
    await expect(goal).toHaveAttribute("data-value", "90")

    await call("logMeasurement", { kind: "weight", value: 80 })
    await screen.getByTestId(testIds.nav.tab("today")).tap()
    await expect(screen.getByTestId(testIds.today.goalCard).getByTestId(testIds.goals.goal(id))).toHaveAttribute("data-state", GOAL_STATES.reached)

    await screen.getByTestId(testIds.today.goalCard).tap()
    await screen.getByTestId(testIds.goals.edit(id)).tap()
    await expect(screen.getByTestId(testIds.goals.direction("down"))).toHaveAttribute("data-state", CHOICE_STATES.selected)
    await screen.getByTestId(testIds.goals.target).fill("75")
    await screen.getByTestId(testIds.goals.save).tap()
    await expect(goal).toHaveAttribute("data-state", GOAL_STATES.onPace)
    await expect(goal).toHaveAttribute("data-value", "80")
  })

  test("asks for an exercise first when the goal is a lift", { tags: ["smoke"] }, async ({ screen }) => {
    await screen.getByTestId(testIds.today.goalCard).tap()
    await screen.getByTestId(testIds.goals.add).tap()
    await expect(screen.getByTestId(testIds.goals.target)).toHaveCount(0)

    await screen.getByTestId(testIds.exercisePicker.search).fill("Squat")
    await screen.getByTestId(testIds.exercisePicker.option("Squat")).tap()
    await screen.getByTestId(testIds.goals.target).fill("140")
    await screen.getByTestId(testIds.goals.save).tap()
    await expect(screen.getByTestId(testIds.goals.save)).toHaveCount(0)
    await expect(screen.getByTestId(testIds.goals.add)).toBeVisible()
  })
})
