import { Clock, Effect } from "effect"
import { effect } from "reylo/effect"
import { daysBetween } from "~/domain/days"
import {
  HEALTH_NUTRIENTS,
  MAX_NUTRITION_DAYS,
  nutritionDays,
  type FoodSource,
  type NutritionTargets,
} from "~/domain/nutrition"
import type { FoodInput } from "~/domain/schema"
import { Invalid, NotFound } from "./errors"
import { CurrentUser } from "./repo"
import foodAdd from "./sql/food/add.sql"
import foodDelete from "./sql/food/delete.sql"
import foodHealth from "./sql/food/health.sql"
import foodList from "./sql/food/list.sql"
import foodUpdate from "./sql/food/update.sql"

/**
 * The food log: entries logged in the app or by the coach, read back next to what Apple
 * Health has from a food tracker. See src/domain/nutrition.ts for the rules.
 */

/** The Health daily metrics that hold food, as opposed to sleep, steps and the rest. */
const DIETARY_METRICS = Object.values(HEALTH_NUTRIENTS)

const checkSpan = (from: string, to: string) => {
  const span = daysBetween(from, to)

  if (span < 0) return Effect.fail(new Invalid({ reason: "The first day comes after the last" }))

  if (span >= MAX_NUTRITION_DAYS) return Effect.fail(new Invalid({ reason: `Ask for at most ${MAX_NUTRITION_DAYS} days at a time` }))

  return Effect.void
}

export const logFood = Effect.fn("logFood")(function* (day: string, food: FoodInput, source: FoodSource) {
  const user = yield* CurrentUser
  const now = yield* Clock.currentTimeMillis

  return yield* effect(foodAdd, {
    userId: user.id,
    day,
    description: food.description,
    calories: food.calories,
    protein: food.protein ?? null,
    carbs: food.carbs ?? null,
    fat: food.fat ?? null,
    source,
    createdAt: now,
  })
})

/** Changes an entry's food. It keeps its day and who logged it. */
export const updateFood = Effect.fn("updateFood")(function* (foodId: number, food: FoodInput) {
  const user = yield* CurrentUser

  const entry = yield* effect(foodUpdate, {
    id: foodId,
    userId: user.id,
    description: food.description,
    calories: food.calories,
    protein: food.protein ?? null,
    carbs: food.carbs ?? null,
    fat: food.fat ?? null,
  })

  if (!entry) return yield* new NotFound({ what: `Food entry ${foodId}` })

  return entry
})

export const deleteFood = Effect.fn("deleteFood")(function* (foodId: number) {
  const user = yield* CurrentUser

  const deleted = yield* effect(foodDelete, { id: foodId, userId: user.id })

  if (!deleted) return yield* new NotFound({ what: `Food entry ${foodId}` })
})

/**
 * The food log from `from` to `to`: every entry, oldest first, and each day's totals with what
 * Health had. The targets come along so a screen needs nothing else.
 */
export const getNutrition = Effect.fn("getNutrition")(function* (from: string, to: string) {
  const user = yield* CurrentUser

  yield* checkSpan(from, to)

  const { entries, health } = yield* Effect.all(
    {
      entries: effect(foodList, { userId: user.id, from, to }),
      health: effect(foodHealth, { userId: user.id, from, to, metrics: DIETARY_METRICS }),
    },
    { concurrency: 2 },
  )

  const targets: NutritionTargets = { calories: user.calorieTarget, protein: user.proteinTarget }

  return { from, to, targets, entries, days: nutritionDays(from, to, entries, health) }
})
