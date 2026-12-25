import { Clock, Effect } from "effect"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { userById } from "~/server/auth"
import { CurrentUser, finishWorkout } from "~/server/repo"
import { makeServer, type Account, type TestServer } from "./harness"

/** Finishing a workout is all or nothing: it ends together with every weight change it brings, or not at all. */

let server: TestServer

beforeEach(() => {
  server = makeServer()
})

afterEach(() => server.close())

/** A workout in progress where every set of Squat and Bench Press hit the top of the range, so both go up. */
const earnTwoIncreases = async (me: Account) => {
  await me.call("addPlanDay", { name: "Day A" })
  const day = (await me.call("getPlan", {}))!.days[0]!

  for (const exercise of ["Squat", "Bench Press"]) {
    await me.call("addPlanExercise", {
      planDayId: day.id,
      exercise: { exercise, sets: 1, repMin: 5, repMax: 8, targetWeight: 100, increment: 2.5 },
    })
  }

  const workoutId = await me.call("startWorkout", { planDayId: day.id })

  for (const { exerciseId } of (await me.call("getWorkout", { workoutId })).exercises) {
    await me.call("logSet", { workoutId, exerciseId, set: { weight: 100, reps: 8 } })
  }

  return workoutId
}

const targets = async (me: Account) => (await me.call("getPlan", {}))!.days[0]!.exercises.map((exercise) => exercise.targetWeight)

const finishAnswer = (me: Account, workoutId: number) => server.request("call/finishWorkout", { token: me.token, body: { workoutId } })

describe("finishing a workout", () => {
  it.each([
    ["the second weight change", "BEFORE INSERT ON adjustments WHEN (SELECT COUNT(*) FROM adjustments) = 1"],
    ["marking it finished", "BEFORE UPDATE OF finished_at ON workouts"],
  ])("changes nothing when %s fails, and a retry makes every change", async (_, when) => {
    const me = await server.signUp()
    const workoutId = await earnTwoIncreases(me)

    server.exec(`CREATE TRIGGER refuse ${when} BEGIN SELECT RAISE(ABORT, 'refused'); END`)

    expect((await finishAnswer(me, workoutId)).status).toBe(500)
    expect((await me.call("getWorkout", { workoutId })).workout.finishedAt).toBeNull()
    expect(await targets(me)).toEqual([100, 100])
    expect((await me.call("getToday", {})).today.adjustments).toEqual([])

    server.exec("DROP TRIGGER refuse")

    const finished = await me.call("finishWorkout", { workoutId })

    expect(finished.adjustments.map((item) => item.exerciseName).toSorted()).toEqual(["Bench Press", "Squat"])
    expect(await targets(me)).toEqual([102.5, 102.5])
  })

  it("answers a repeat with the same changes and makes none twice", async () => {
    const me = await server.signUp()
    const workoutId = await earnTwoIncreases(me)
    const first = await me.call("finishWorkout", { workoutId })

    expect(await me.call("finishWorkout", { workoutId })).toEqual(first)
    expect(await targets(me)).toEqual([102.5, 102.5])
  })

  it("makes each change once when another finish lands between its reads and its writes", async () => {
    const me = await server.signUp()
    const workoutId = await earnTwoIncreases(me)
    const userId = server.readText(`SELECT id FROM users WHERE email = '${me.email}'`)

    // The first finish reads the time once it has read the workout. The second one runs whole at that moment.
    let raced = false

    const result = await server.run(
      Effect.gen(function* () {
        const user = yield* userById(userId)
        const clock = yield* Clock.Clock

        const racing: Clock.Clock = Object.assign(Object.create(clock), {
          currentTimeMillis: Effect.suspend(() => {
            if (raced) return clock.currentTimeMillis
            raced = true

            return Effect.promise(() => me.call("finishWorkout", { workoutId })).pipe(Effect.andThen(clock.currentTimeMillis))
          }),
        })

        return yield* finishWorkout(workoutId).pipe(
          Effect.provideService(Clock.Clock, racing),
          Effect.provideService(CurrentUser, user),
        )
      }),
    )

    expect(raced).toBe(true)
    expect(result.adjustments).toHaveLength(2)
    expect(await targets(me)).toEqual([102.5, 102.5])
  })

  it("keeps an empty workout whole when throwing it away fails, and a retry removes it", async () => {
    const me = await server.signUp()
    const workoutId = await me.call("startOpenWorkout", {})

    await me.call("addWorkoutExercise", { workoutId, exercise: "Squat" })
    server.exec("CREATE TRIGGER refuse BEFORE DELETE ON workouts BEGIN SELECT RAISE(ABORT, 'refused'); END")

    expect((await finishAnswer(me, workoutId)).status).toBe(500)
    expect((await me.call("getWorkout", { workoutId })).exercises).toHaveLength(1)

    server.exec("DROP TRIGGER refuse")

    expect((await me.call("finishWorkout", { workoutId })).discarded).toBe(true)
    expect((await me.call("getToday", {})).today.activeWorkout).toBeNull()
  })
})
