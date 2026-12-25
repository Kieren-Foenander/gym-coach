import { Pressable, View } from "react-native"
import { MAX_GOALS } from "~/domain/goals"
import { localDay } from "~/domain/health"
import { testIds } from "~/domain/test-ids"
import { describeError } from "@/api/client"
import { BackLink, Button, CARD_CLASS, Loading, PageTitle, Screen, Text } from "@/components/ui"
import { useCall } from "@/data/calls"
import { useUser } from "@/features/user"
import { cn } from "@/lib/cn"
import { useNow } from "@/lib/useNow"
import type { AppScreenProps } from "@/navigation"
import { GoalProgress } from "./GoalProgress"

/** Goals with a target and a date: each one's progress, changing it, and setting another. */
export function GoalsScreen({ navigation }: AppScreenProps<"Goals">) {
  const { unit } = useUser()
  const today = localDay(useNow())
  const { data: goals, error } = useCall("getGoals", {})

  return (
    <Screen>
      <BackLink testID={testIds.goals.back} onPress={navigation.goBack} />
      <PageTitle>Goals</PageTitle>
      {goals ? (
        <View className="gap-3">
          <Text className="text-muted">
            Progress comes from what you log. The white mark on a bar is where you would be today on a straight line to the target.
          </Text>
          {goals.map((goal) => (
            <Pressable
              key={goal.id}
              testID={testIds.goals.edit(goal.id)}
              accessibilityRole="button"
              accessibilityHint="Changes the goal"
              onPress={() => navigation.navigate("EditGoal", { goalId: goal.id })}
              className={cn(CARD_CLASS, "active:bg-raised")}
            >
              <GoalProgress goal={goal} today={today} unit={unit} />
            </Pressable>
          ))}
          {goals.length < MAX_GOALS ? (
            <Button testID={testIds.goals.add} variant={goals.length === 0 ? "primary" : "secondary"} onPress={() => navigation.navigate("EditGoal", {})}>
              Add goal
            </Button>
          ) : null}
        </View>
      ) : (
        <Loading error={error ? describeError(error) : null} />
      )}
    </Screen>
  )
}
