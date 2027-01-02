import { describe } from "@e2e-dev/web"
import { dayKey, FOOD_STATES } from "../../src/domain/test-ids"
import { callsAs, expect, test, testIds } from "./support"

describe("food on Today", { platforms: ["web"] }, () => {
  test("shows what was eaten, then what is left of a target, then that it is over", { tags: ["smoke"] }, async ({ app, browser, person, screen }) => {
    const call = await callsAs(app.baseUrl, person)
    const food = screen.getByTestId(testIds.today.food)
    const day = dayKey(Date.now())

    await call("logFood", { day, food: { description: "Todd's stir fry, 380 g", calories: 480 } })
    await browser.reload()
    await expect(food).toHaveAttribute("data-state", FOOD_STATES.noTarget)
    await expect(food).toHaveAttribute("data-value", "480")

    await call("updateProfile", { calorieTarget: 1600 })
    await browser.reload()
    await expect(food).toHaveAttribute("data-state", FOOD_STATES.left)
    await expect(food).toHaveAttribute("data-value", "1120")

    await call("logFood", { day, food: { description: "Birthday cake", calories: 1200 } })
    await browser.reload()
    await expect(food).toHaveAttribute("data-state", FOOD_STATES.over)
    await expect(food).toHaveAttribute("data-value", "-80")
  })
})
