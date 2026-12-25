import type { Direction } from "./schema"
import { countsTowardPlan, restAfterSet, type SetType } from "./sets"

/**
 * Supersets: exercises next to each other in a plan day, done back to back with one rest after the
 * round. Three or more make a circuit; the app treats them the same. Each exercise carries the number of
 * its superset (1, 2, ... down the day), or null when it is done on its own. A superset is always a run
 * of neighbours with at least two exercises, and every change here keeps it so.
 */
export type SupersetGroup = number | null

/** Missing on a plan a phone cached before supersets existed. */
interface Grouped {
  readonly superset?: SupersetGroup | undefined
}

/** Numbers the runs of neighbours 1, 2, ... from the top, and takes the number off any exercise left alone. */
export const tidySupersets = (groups: ReadonlyArray<SupersetGroup>): ReadonlyArray<SupersetGroup> => {
  let number = 0

  return groups.map((group, index) => {
    if (group === null) return null

    const follows = index > 0 && groups[index - 1] === group

    if (!follows && groups[index + 1] !== group) return null

    if (!follows) number += 1

    return number
  })
}

/** The groups for a day written as "in a superset with the exercise before it" or not. */
export const supersetsFromLinks = (links: ReadonlyArray<boolean>): ReadonlyArray<SupersetGroup> => {
  let run = 0

  return tidySupersets(links.map((linked, index) => (linked && index > 0 ? run : ++run)))
}

/** Whether an exercise is in a superset with the one before it. */
export const isLinkedToPrevious = (exercises: ReadonlyArray<Grouped>, index: number): boolean => {
  const group = exercises[index]?.superset ?? null

  return index > 0 && group !== null && exercises[index - 1]?.superset === group
}

/** Joins an exercise to the one before it, or parts them. The exercises linked after it stay with it. */
export const withLink = (groups: ReadonlyArray<SupersetGroup>, index: number, linked: boolean): ReadonlyArray<SupersetGroup> => {
  const day = groups.map((superset) => ({ superset }))

  return supersetsFromLinks(groups.map((_, at) => (at === index ? linked : isLinkedToPrevious(day, at))))
}

/**
 * The order of a day after moving one exercise a place up or down, as the old indexes. Inside its superset
 * an exercise swaps places; at the superset's edge the whole superset moves, and anything moving past a
 * superset passes all of it, so moving never splits one. Null when it is already at that end.
 */
export const movedInDay = (groups: ReadonlyArray<SupersetGroup>, index: number, direction: Direction): ReadonlyArray<number> | null => {
  const indexes = groups.map((_, at) => at)
  const to = direction === "up" ? index - 1 : index + 1

  if (index < 0 || index >= groups.length || to < 0 || to >= groups.length) return null

  const blockOf = (at: number) => (groups[at] === null ? [at] : indexes.filter((other) => groups[other] === groups[at]))
  const inside = groups[index] !== null && groups[index] === groups[to]
  const moving = inside ? [index] : blockOf(index)
  const passed = inside ? [to] : blockOf(to)
  const [first, second] = direction === "up" ? [moving, passed] : [passed, moving]
  const start = Math.min(...moving, ...passed)
  const end = Math.max(...moving, ...passed)

  return [...indexes.slice(0, start), ...first, ...second, ...indexes.slice(end + 1)]
}

/** What a superset is called on screen: A, B, ... down the day. */
export const supersetName = (group: number): string => `Superset ${String.fromCharCode(64 + group)}`

/** Where an exercise stands in its superset, saying what comes after its set: "Superset A · then Barbell Row". Null outside one. */
export const describeSuperset = (exercises: ReadonlyArray<Grouped & { readonly name: string }>, index: number): string | null => {
  const group = exercises[index]?.superset ?? null

  if (group === null) return null

  const next = exercises[index + 1]

  return `${supersetName(group)} · then ${next && next.superset === group ? next.name : "rest"}`
}

interface RestingExercise extends Grouped {
  /** Sets the plan asks for, and those done before the set just logged. */
  readonly planned: number
  readonly logged: number
  readonly restSeconds: number
}

/** A set that was tapped: the rest to take after it, and what to call as it is saved. */
export interface TappedSet {
  /** The rest to start now it is saved, 0 to end the one running, or null when a later tap already decided. */
  readonly saved: () => number | null
  /** Its request is over, saved or not, and the workout has been read again. */
  readonly settled: () => void
}

/**
 * Works out rests from the sets tapped, for a client that shows a set only once the server has it. Both
 * sets of a round can be tapped before either is saved, and be saved in either order.
 */
export const trackTaps = () => {
  /** What each exercise's count will be once its set on the way is saved. */
  const counts = new Map<string, number>()
  let taps = 0
  let decided = 0

  return (exercises: ReadonlyArray<RestingExercise & { readonly name: string }>, index: number, type: SetType): TappedSet => {
    const counted = exercises.map((exercise) => ({ ...exercise, logged: Math.max(exercise.logged, counts.get(exercise.name) ?? 0) }))
    const { name, logged } = counted[index]!
    const seconds = restAfterLogging(counted, index, type)
    const tap = ++taps

    if (countsTowardPlan({ type })) counts.set(name, logged + 1)

    return {
      saved: () => {
        if (tap < decided) return null

        decided = tap

        return seconds
      },
      settled: () => {
        counts.delete(name)
      },
    }
  }
}

/**
 * How long to rest after logging a set. In a superset there is none until everyone's set of the round is
 * done, then the longest rest among them. An exercise more than a round behind was left out, so it is not waited for.
 */
export const restAfterLogging = (exercises: ReadonlyArray<RestingExercise>, index: number, type: SetType): number => {
  const exercise = exercises[index]!
  const group = exercise.superset ?? null

  if (group === null || type === "warmup") return restAfterSet(type, exercise.restSeconds)

  const members = exercises.filter((other) => other.superset === group)
  const round = exercise.logged + (countsTowardPlan({ type }) ? 1 : 0)
  const waiting = members.some((other) => other !== exercise && other.logged < other.planned && other.logged === round - 1)

  return waiting ? 0 : Math.max(...members.map((other) => other.restSeconds))
}
