import { createFileRoute } from "@tanstack/react-router"
import { useState } from "react"
import { GoalForm, GoalProgress } from "~/components/goals"
import { BackButton, Button, cardClass, PageTitle, Sheet, useNow } from "~/components/ui"
import { MAX_GOALS, type Goal } from "~/domain/goals"
import { localDay } from "~/domain/health"
import { testIds } from "~/domain/test-ids"
import { getGoals } from "~/functions/api"

export const Route = createFileRoute("/_app/goals")({
  loader: () => getGoals(),
  component: GoalsPage,
})

/** Goals with a target and a date: each one's progress, changing it, and setting another. */
function GoalsPage() {
  const now = useNow()

  return (
    <>
      <BackButton fallback="/" />
      <PageTitle>Goals</PageTitle>
      {now === null ? null : <GoalList today={localDay(now)} />}
    </>
  )
}

function GoalList({ today }: { readonly today: string }) {
  const goals = Route.useLoaderData()
  const { user } = Route.useRouteContext()
  const [editing, setEditing] = useState<Goal | "new" | null>(null)
  const close = () => setEditing(null)

  return (
    <div className="space-y-3">
      <p className="text-muted">
        Progress comes from what you log. The white mark on a bar is where you would be today on a straight line to the target.
      </p>
      {goals.map((goal) => (
        <button
          key={goal.id}
          type="button"
          className={`${cardClass} block w-full text-left active:bg-raised`}
          data-testid={testIds.goals.edit(goal.id)}
          onClick={() => setEditing(goal)}
        >
          <GoalProgress goal={goal} today={today} unit={user.unit} />
        </button>
      ))}
      {goals.length < MAX_GOALS ? (
        <Button variant={goals.length === 0 ? "primary" : "secondary"} className="w-full" data-testid={testIds.goals.add} onClick={() => setEditing("new")}>
          Add goal
        </Button>
      ) : null}
      {editing === null ? null : (
        <Sheet title={editing === "new" ? "New goal" : "Change goal"} onClose={close}>
          <GoalForm {...(editing === "new" ? {} : { goal: editing })} today={today} unit={user.unit} onDone={close} />
        </Sheet>
      )}
    </div>
  )
}
