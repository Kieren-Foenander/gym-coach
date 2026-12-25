import { useState } from "react"
import { Alert, View } from "react-native"
import { shiftDay } from "~/domain/days"
import {
  emptyGoalForm,
  GOAL_DIRECTION_LABELS,
  GOAL_DIRECTIONS,
  GOAL_METRIC_LABELS,
  GOAL_METRICS,
  GOAL_WEEKS,
  goalFormFor,
  goalTitle,
  isExerciseMetric,
  metricSuits,
  readGoalForm,
  type Goal,
  type GoalForm as Form,
  type GoalMetric,
} from "~/domain/goals"
import { localDay } from "~/domain/health"
import { testIds } from "~/domain/test-ids"
import { distanceUnit, measurementUnit, type Unit } from "~/domain/units"
import { call } from "@/api/session"
import { Button, Chip, Display, ErrorNote, Field, Loading, SheetScreen, Text, TextInput } from "@/components/ui"
import { useAction, useCall } from "@/data/calls"
import { ExercisePicker } from "@/features/exercises/ExercisePicker"
import { useUser } from "@/features/user"
import { useNow } from "@/lib/useNow"
import type { AppScreenProps } from "@/navigation"

/** Sets a goal, or changes the target and date of the one given. */
export function GoalSheet({ navigation, route }: AppScreenProps<"EditGoal">) {
  const { goalId } = route.params
  const today = localDay(useNow())
  const { data: goals } = useCall("getGoals", {})
  const goal = goals?.find((item) => item.id === goalId)

  return (
    <SheetScreen title={goalId === undefined ? "New goal" : "Change goal"} onClose={navigation.goBack}>
      {goalId !== undefined && !goal ? <Loading error={null} /> : <GoalForm goal={goal} today={today} onDone={navigation.goBack} />}
    </SheetScreen>
  )
}

const targetLabel = (metric: GoalMetric, unit: Unit) => {
  if (metric === "cardioTime") return "Target time (min:sec)"

  if (metric === "oneRepMax" || metric === "topSet") return `Target (${unit})`

  return `Target (${measurementUnit(metric, unit)})`
}

interface GoalFormProps {
  /** The goal being changed. Without one, a new goal is set. */
  readonly goal: Goal | undefined
  readonly today: string
  readonly onDone: () => void
}

function GoalForm({ goal, today, onDone }: GoalFormProps) {
  const { unit } = useUser()
  const { act, pending, error } = useAction()
  const [form, setForm] = useState<Form>(() => (goal ? goalFormFor(goal) : emptyGoalForm(today)))
  const [problem, setProblem] = useState<string | null>(null)
  const change = (patch: Partial<Form>) => setForm((before) => ({ ...before, ...patch }))
  const needsExercise = isExerciseMetric(form.metric)
  const timed = form.metric === "cardioTime"

  // An exercise picked for a weight does not carry over to a cardio time, or the other way.
  const pickMetric = (metric: GoalMetric) =>
    change({ metric, direction: null, target: "", exercise: isExerciseMetric(metric) && form.exercise !== "" && metricSuits(metric, form.exercise) ? form.exercise : "" })

  const pickExercise = (exercise: string) => {
    if (metricSuits(form.metric, exercise)) {
      setProblem(null)
      change({ exercise })
    } else setProblem(timed ? `${exercise} is not cardio` : `${exercise} is cardio. Pick Cardio time for it`)
  }

  const submit = () => {
    const read = readGoalForm(form, today)

    if ("problem" in read) {
      setProblem(read.problem)

      return
    }

    setProblem(null)

    void act(async () => {
      if (goal) await call("updateGoal", { goalId: goal.id, day: today, changes: { target: read.goal.target, targetDay: read.goal.targetDay, direction: read.goal.direction } })
      else await call("createGoal", { day: today, goal: read.goal })

      onDone()
    })
  }

  const remove = (goalId: number) =>
    Alert.alert("Remove this goal?", "What you logged is kept.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Remove",
        style: "destructive",
        onPress: () =>
          void act(async () => {
            await call("deleteGoal", { goalId })
            onDone()
          }),
      },
    ])

  return (
    <View className="gap-4 pb-2">
      {goal ? (
        <Text className="font-semibold">{goalTitle(goal, unit)}</Text>
      ) : (
        <View accessibilityLabel="What the goal is about" className="flex-row flex-wrap gap-2">
          {GOAL_METRICS.map((metric) => (
            <Chip
              key={metric}
              testID={testIds.goals.metric(metric)}
              label={GOAL_METRIC_LABELS[metric]}
              selected={form.metric === metric}
              onPress={() => pickMetric(metric)}
            />
          ))}
        </View>
      )}
      {!goal && needsExercise && form.exercise === "" ? (
        <>
          <ErrorNote message={problem} />
          <ExercisePicker taken={[]} group={timed ? "Cardio" : ""} disabled={pending} onPick={pickExercise} />
        </>
      ) : (
        <>
          {!goal && needsExercise ? (
            <View className="flex-row items-center justify-between gap-3">
              <Display numberOfLines={1} className="flex-1 text-2xl">
                {form.exercise}
              </Display>
              <Button variant="ghost" className="px-3" onPress={() => change({ exercise: "" })}>
                Change
              </Button>
            </View>
          ) : null}
          {!goal && timed ? (
            <Field label={`Distance (${distanceUnit(unit)})`}>
              <TextInput testID={testIds.goals.distance} keyboardType="decimal-pad" value={form.distance} onChangeText={(distance) => change({ distance })} />
            </Field>
          ) : null}
          {needsExercise ? null : (
            <View accessibilityLabel="Which way it should go" className="flex-row gap-2">
              {GOAL_DIRECTIONS.map((direction) => (
                <Chip
                  key={direction}
                  testID={testIds.goals.direction(direction)}
                  label={GOAL_DIRECTION_LABELS[direction]}
                  selected={form.direction === direction}
                  onPress={() => change({ direction })}
                />
              ))}
            </View>
          )}
          <Field label={targetLabel(form.metric, unit)}>
            <TextInput
              testID={testIds.goals.target}
              keyboardType={timed ? "numbers-and-punctuation" : "decimal-pad"}
              placeholder={timed ? "25:00" : ""}
              value={form.target}
              onChangeText={(target) => change({ target })}
            />
          </Field>
          <Field label="By (year-month-day)">
            <TextInput
              testID={testIds.goals.targetDay}
              keyboardType="numbers-and-punctuation"
              autoCorrect={false}
              maxLength={10}
              value={form.targetDay}
              onChangeText={(targetDay) => change({ targetDay })}
            />
          </Field>
          <View accessibilityLabel="How long from today" className="flex-row gap-2">
            {GOAL_WEEKS.map((weeks) => (
              <Button
                key={weeks}
                testID={testIds.goals.weeks(weeks)}
                className="flex-1 px-2"
                onPress={() => change({ targetDay: shiftDay(today, weeks * 7) })}
              >
                {`${weeks} wk`}
              </Button>
            ))}
          </View>
          <ErrorNote message={problem ?? error} />
          <Button testID={testIds.goals.save} variant="primary" disabled={pending} onPress={submit}>
            {goal ? "Save" : "Set goal"}
          </Button>
        </>
      )}
      {goal ? (
        <Button testID={testIds.goals.remove} variant="danger" disabled={pending} onPress={() => remove(goal.id)}>
          Remove goal
        </Button>
      ) : null}
    </View>
  )
}
