import { View } from "react-native"
import { describePace, formatGoalValue, goalPace, goalTitle, type Goal, type GoalState } from "~/domain/goals"
import { testIds } from "~/domain/test-ids"
import type { Unit } from "~/domain/units"
import { Text } from "@/components/ui"
import { cn } from "@/lib/cn"

const STATE_COLORS: Record<GoalState, string> = {
  waiting: "text-faint",
  onPace: "text-accent",
  behind: "text-amber-300",
  reached: "text-accent",
  missed: "text-faint",
}

interface GoalProgressProps {
  readonly goal: Goal
  /** The phone's day. */
  readonly today: string
  readonly unit: Unit
}

/** One goal: how far it has come, a mark on the bar where it should be by today, and whether that is on pace. */
export function GoalProgress({ goal, today, unit }: GoalProgressProps) {
  const pace = goalPace(goal, today)
  const percent = Math.round(pace.done * 100)

  return (
    <View testID={testIds.goals.goal(goal.id)}>
      <View className="flex-row items-baseline justify-between gap-3 pb-1.5">
        <Text numberOfLines={1} className="flex-1 font-semibold">
          {goalTitle(goal, unit)}
        </Text>
        <Text className="text-sm tabular-nums text-muted">
          <Text className="text-sm font-semibold">{goal.current === null ? "–" : formatGoalValue(goal.metric, goal.current.value, unit)}</Text> /{" "}
          {formatGoalValue(goal.metric, goal.target, unit)}
        </Text>
      </View>
      <View
        accessibilityRole="progressbar"
        accessibilityLabel={`${goalTitle(goal, unit)}, progress to the target`}
        accessibilityValue={{ min: 0, max: 100, now: percent }}
        className="h-2 rounded-full bg-raised"
      >
        <View className={cn("h-full rounded-full", pace.state === "behind" ? "bg-amber-300" : "bg-accent")} style={{ width: `${percent}%` }} />
        {pace.state === "onPace" || pace.state === "behind" ? (
          <View className="absolute -inset-y-1 w-0.5 rounded-full bg-white" style={{ left: `${Math.round(pace.due * 100)}%` }} />
        ) : null}
      </View>
      <Text className={cn("pt-1.5 text-sm", STATE_COLORS[pace.state])}>{describePace(goal, pace, unit)}</Text>
    </View>
  )
}
