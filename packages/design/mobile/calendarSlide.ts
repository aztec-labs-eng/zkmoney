import { monthGrid, type CalendarDay, type CalendarMonth, type DateRange } from "./calendarRange.ts"
import type { Point } from "./Drag"

/** A finger sliding over a month to pick a range. */
export interface Slide {
  /** The day the finger came down on, which stays one end of the range. */
  readonly start: CalendarDay
  /** The day it is over, or the nearest to it that can be picked. */
  readonly over: CalendarDay
  /** It has been over another day than `start`. Until then it is a tap. */
  readonly moved: boolean
}

/**
 * The cell of a month's grid under a finger at `x` and `y`, counted from the first week's Monday, or
 * the nearest to a finger off the grid. The cells share the grid's `width` and its `height`.
 */
export function cellAt(x: number, y: number, width: number, height: number, weeks: number) {
  "worklet"
  const column = Math.min(6, Math.max(0, Math.floor((x / width) * 7)))
  const week = Math.min(weeks - 1, Math.max(0, Math.floor((y / height) * weeks)))
  return week * 7 + column
}

/** How far a finger goes before it slides, in points. A worklet captures it, so it comes first. */
const SLIDE_START = 10

/**
 * Whether a finger that came down at `from` has gone far enough to slide. Until then it is a tap that
 * rolls, which may cross on to the next day.
 */
export function isSliding(from: Point, at: Point) {
  "worklet"
  return Math.hypot(at.x - from.x, at.y - from.y) >= SLIDE_START
}

/** Whether a day can be picked: none after `max`. */
export const canPick = (day: CalendarDay, max?: CalendarDay) => max === undefined || day <= max

/** The slide of a finger that comes down on `cell`: none unless it holds a day that can be picked. */
export function startSlide(
  month: CalendarMonth,
  cell: number,
  max?: CalendarDay,
): Slide | undefined {
  const day = monthGrid(month).flat()[cell]
  return day && canPick(day, max) ? { start: day, over: day, moved: false } : undefined
}

/**
 * The slide once its finger is over `cell`: the same one while it stays on its day. A cell before
 * the month's first day or after its last stands for that day, and a day after `max` for `max`.
 */
export function moveSlide(
  slide: Slide,
  month: CalendarMonth,
  cell: number,
  max?: CalendarDay,
): Slide {
  const cells = monthGrid(month).flat()
  const days = cells.filter((day) => day !== null)
  const lead = cells.findIndex((day) => day !== null)
  const near = days[Math.min(days.length - 1, Math.max(0, cell - lead))]!
  const over = max !== undefined && near > max ? max : near
  return over === slide.over ? slide : { ...slide, over, moved: true }
}

/** The range a slide picks, whichever way the finger went. */
export const slideRange = ({ start, over }: Slide): DateRange =>
  start <= over ? { from: start, to: over } : { from: over, to: start }
