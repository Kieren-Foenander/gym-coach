import { Link } from "@tanstack/react-router"
import { useState, type FormEvent } from "react"
import { ExercisePicker } from "~/components/exercise"
import { ChevronIcon } from "~/components/icons"
import { Button, cardClass, ErrorNote, Field, SectionTitle, TextInput, useAction } from "~/components/ui"
import { shiftDay } from "~/domain/days"
import {
  describePace,
  emptyGoalForm,
  formatGoalValue,
  GOAL_DIRECTION_LABELS,
  GOAL_DIRECTIONS,
  GOAL_METRIC_LABELS,
  GOAL_METRICS,
  GOAL_STATES,
  GOAL_WEEKS,
  goalFormFor,
  goalPace,
  goalTitle,
  isExerciseMetric,
  metricSuits,
  readGoalForm,
  type Goal,
  type GoalForm as Form,
  type GoalMetric,
  type GoalState,
} from "~/domain/goals"
import { CHOICE_STATES, testIds } from "~/domain/test-ids"
import { distanceUnit, measurementUnit, type Unit } from "~/domain/units"
import { createGoal, deleteGoal, updateGoal } from "~/functions/api"

const STATE_COLORS: Record<GoalState, string> = {
  waiting: "text-faint",
  onPace: "text-accent",
  behind: "text-amber-300",
  reached: "text-accent",
  missed: "text-faint",
}

interface GoalProgressProps {
  readonly goal: Goal
  /** The device's day. */
  readonly today: string
  readonly unit: Unit
}

/** One goal: how far it has come, a mark on the bar where it should be by today, and whether that is on pace. */
export function GoalProgress({ goal, today, unit }: GoalProgressProps) {
  const pace = goalPace(goal, today)

  return (
    <div data-testid={testIds.goals.goal(goal.id)} data-state={GOAL_STATES[pace.state]} data-value={goal.current?.value}>
      <div className="flex items-baseline justify-between gap-3 pb-1.5">
        <span className="truncate font-semibold">{goalTitle(goal, unit)}</span>
        <span className="tabular shrink-0 text-sm text-muted">
          <span className="font-semibold text-white">{goal.current === null ? "–" : formatGoalValue(goal.metric, goal.current.value, unit)}</span> /{" "}
          {formatGoalValue(goal.metric, goal.target, unit)}
        </span>
      </div>
      <div
        className="relative h-2 rounded-full bg-raised"
        role="progressbar"
        aria-label={`${goalTitle(goal, unit)}, progress to the target`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(pace.done * 100)}
      >
        <div className={`h-full rounded-full ${pace.state === "behind" ? "bg-amber-300" : "bg-accent"}`} style={{ width: `${pace.done * 100}%` }} />
        {pace.state === "onPace" || pace.state === "behind" ? (
          <span className="absolute -inset-y-1 w-0.5 rounded-full bg-white" style={{ left: `${pace.due * 100}%` }} aria-hidden="true" />
        ) : null}
      </div>
      <p className={`pt-1.5 text-sm ${STATE_COLORS[pace.state]}`}>{describePace(goal, pace, unit)}</p>
    </div>
  )
}

interface GoalCardProps {
  readonly goals: ReadonlyArray<Goal>
  /** The device's day, or null before it is known. */
  readonly today: string | null
  readonly unit: Unit
}

/** The goals on the home screen, leading to their page. Invites setting one when there are none. */
export function GoalCard({ goals, today, unit }: GoalCardProps) {
  return (
    <>
      <SectionTitle>Goals</SectionTitle>
      <Link to="/goals" className={`${cardClass} block active:bg-raised`} data-testid={testIds.today.goalCard}>
        <div className="flex items-center gap-3">
          {goals.length === 0 || today === null ? (
            <p className="min-w-0 flex-1 text-muted">
              {goals.length === 0 ? "Set a target and a date, such as a 100 kg squat by March, and see whether you are on pace." : " "}
            </p>
          ) : (
            <div className="min-w-0 flex-1 space-y-4">
              {goals.map((goal) => (
                <GoalProgress key={goal.id} goal={goal} today={today} unit={unit} />
              ))}
            </div>
          )}
          <ChevronIcon className="size-5 shrink-0 text-faint" />
        </div>
      </Link>
    </>
  )
}

interface GoalFormProps {
  /** The goal being changed. Without one, a new goal is set. */
  readonly goal?: Goal
  readonly today: string
  readonly unit: Unit
  readonly onDone: () => void
}

const targetLabel = (metric: GoalMetric, unit: Unit) => {
  if (metric === "cardioTime") return "Target time (min:sec)"

  if (metric === "oneRepMax" || metric === "topSet") return `Target (${unit})`

  return `Target (${measurementUnit(metric, unit)})`
}

/** Sets a goal, or changes the target and date of one. */
export function GoalForm({ goal, today, unit, onDone }: GoalFormProps) {
  const { act, pending, error } = useAction()
  const [form, setForm] = useState<Form>(() => (goal ? goalFormFor(goal) : emptyGoalForm(today)))
  const [problem, setProblem] = useState<string | null>(null)
  const change = (patch: Partial<Form>) => setForm((before) => ({ ...before, ...patch }))
  const needsExercise = isExerciseMetric(form.metric)

  // An exercise picked for a weight does not carry over to a cardio time, or the other way.
  const pickMetric = (metric: GoalMetric) =>
    change({ metric, direction: null, target: "", exercise: isExerciseMetric(metric) && form.exercise !== "" && metricSuits(metric, form.exercise) ? form.exercise : "" })

  const pickExercise = (exercise: string) => {
    if (metricSuits(form.metric, exercise)) {
      setProblem(null)
      change({ exercise })
    } else setProblem(form.metric === "cardioTime" ? `${exercise} is not cardio` : `${exercise} is cardio. Pick Cardio time for it`)
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()

    const read = readGoalForm(form, today)

    if ("problem" in read) {
      setProblem(read.problem)

      return
    }

    setProblem(null)

    void act(async () => {
      if (goal) await updateGoal({ data: { goalId: goal.id, day: today, changes: { target: read.goal.target, targetDay: read.goal.targetDay, direction: read.goal.direction } } })
      else await createGoal({ data: { day: today, goal: read.goal } })

      onDone()
    })
  }

  const remove = (goalId: number) => {
    if (!window.confirm("Remove this goal? What you logged is kept.")) return

    void act(async () => {
      await deleteGoal({ data: { goalId } })
      onDone()
    })
  }

  return (
    <form onSubmit={submit} className="space-y-4 pb-2">
      {goal ? (
        <p className="font-semibold">{goalTitle(goal, unit)}</p>
      ) : (
        <div className="flex flex-wrap gap-2" role="group" aria-label="What the goal is about">
          {GOAL_METRICS.map((metric) => (
            <button
              key={metric}
              type="button"
              aria-pressed={form.metric === metric}
              data-testid={testIds.goals.metric(metric)}
              data-state={form.metric === metric ? CHOICE_STATES.selected : CHOICE_STATES.unselected}
              className={`min-h-11 rounded-full px-4 font-semibold transition-colors ${form.metric === metric ? "bg-accent text-accent-ink" : "bg-raised text-muted"}`}
              onClick={() => pickMetric(metric)}
            >
              {GOAL_METRIC_LABELS[metric]}
            </button>
          ))}
        </div>
      )}
      {!goal && needsExercise && form.exercise === "" ? (
        <>
          <ErrorNote message={problem} />
          <ExercisePicker taken={[]} {...(form.metric === "cardioTime" ? { group: "Cardio" } : {})} disabled={pending} onPick={pickExercise} />
        </>
      ) : (
        <>
          {!goal && needsExercise ? (
            <div className="flex items-center justify-between gap-3">
              <h3 className="display min-w-0 truncate text-2xl">{form.exercise}</h3>
              <Button variant="ghost" className="shrink-0 px-3" onClick={() => change({ exercise: "" })}>
                Change
              </Button>
            </div>
          ) : null}
          {!goal && form.metric === "cardioTime" ? (
            <Field label={`Distance (${distanceUnit(unit)})`}>
              <TextInput inputMode="decimal" value={form.distance} data-testid={testIds.goals.distance} onChange={(event) => change({ distance: event.target.value })} />
            </Field>
          ) : null}
          {needsExercise ? null : (
            <div className="flex gap-2" role="group" aria-label="Which way it should go">
              {GOAL_DIRECTIONS.map((direction) => (
                <button
                  key={direction}
                  type="button"
                  aria-pressed={form.direction === direction}
                  data-testid={testIds.goals.direction(direction)}
                  data-state={form.direction === direction ? CHOICE_STATES.selected : CHOICE_STATES.unselected}
                  className={`min-h-11 flex-1 rounded-full px-4 font-semibold transition-colors ${form.direction === direction ? "bg-accent text-accent-ink" : "bg-raised text-muted"}`}
                  onClick={() => change({ direction })}
                >
                  {GOAL_DIRECTION_LABELS[direction]}
                </button>
              ))}
            </div>
          )}
          <Field label={targetLabel(form.metric, unit)}>
            <TextInput
              inputMode={form.metric === "cardioTime" ? "text" : "decimal"}
              placeholder={form.metric === "cardioTime" ? "25:00" : ""}
              value={form.target}
              data-testid={testIds.goals.target}
              onChange={(event) => change({ target: event.target.value })}
            />
          </Field>
          <Field label="By">
            <TextInput
              type="date"
              min={shiftDay(today, 1)}
              value={form.targetDay}
              data-testid={testIds.goals.targetDay}
              onChange={(event) => change({ targetDay: event.target.value })}
            />
          </Field>
          <div className="flex gap-2" role="group" aria-label="How long from today">
            {GOAL_WEEKS.map((weeks) => (
              <Button key={weeks} className="flex-1 px-2" data-testid={testIds.goals.weeks(weeks)} onClick={() => change({ targetDay: shiftDay(today, weeks * 7) })}>
                {weeks} wk
              </Button>
            ))}
          </div>
          <ErrorNote message={problem ?? error} />
          <Button type="submit" variant="primary" className="w-full" disabled={pending} data-testid={testIds.goals.save}>
            {goal ? "Save" : "Set goal"}
          </Button>
        </>
      )}
      {goal ? (
        <Button variant="danger" className="w-full" disabled={pending} data-testid={testIds.goals.remove} onClick={() => remove(goal.id)}>
          Remove goal
        </Button>
      ) : null}
    </form>
  )
}
