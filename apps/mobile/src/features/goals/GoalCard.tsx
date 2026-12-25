import { useNavigation } from "@react-navigation/native"
import { Pressable, View } from "react-native"
import { localDay } from "~/domain/health"
import { testIds } from "~/domain/test-ids"
import { ChevronIcon } from "@/components/icons"
import { CARD_CLASS, SectionTitle, Text } from "@/components/ui"
import { useCall } from "@/data/calls"
import { useUser } from "@/features/user"
import { cn } from "@/lib/cn"
import { colors } from "@/theme"
import { GoalProgress } from "./GoalProgress"

/** The goals on the home screen, leading to their screen. Invites setting one when there are none. */
export function GoalCard({ now }: { readonly now: number }) {
  const navigation = useNavigation()
  const { unit } = useUser()
  const { data: goals } = useCall("getGoals", {})

  // Nothing to say until the goals are known: an invitation would flash up for someone who has some.
  if (!goals) return null

  return (
    <>
      <SectionTitle>Goals</SectionTitle>
      <Pressable
        testID={testIds.today.goalCard}
        accessibilityRole="button"
        accessibilityHint="Opens your goals"
        onPress={() => navigation.navigate("Goals")}
        className={cn(CARD_CLASS, "active:bg-raised")}
      >
        <View className="flex-row items-center gap-3">
          {goals.length === 0 ? (
            <Text className="flex-1 text-muted">Set a target and a date, such as a 100 kg squat by March, and see whether you are on pace.</Text>
          ) : (
            <View className="flex-1 gap-4">
              {goals.map((goal) => (
                <GoalProgress key={goal.id} goal={goal} today={localDay(now)} unit={unit} />
              ))}
            </View>
          )}
          <ChevronIcon size={14} color={colors.faint} />
        </View>
      </Pressable>
    </>
  )
}
