import { useRef, useState } from "react"
import { Pressable, View } from "react-native"
import { runOnJS, useSharedValue } from "react-native-reanimated"
import {
  addMonths,
  isInRange,
  monthGrid,
  monthOfDay,
  type CalendarDay,
  type CalendarMonth,
  type DateRange,
} from "./calendarRange"
import {
  canPick,
  cellAt,
  isSliding,
  moveSlide,
  slideRange,
  startSlide,
  type Slide,
} from "./calendarSlide"
import { Drag, type Point } from "./Drag"
import { SAME_TOUCH } from "./dragTouch"
import { haptic } from "./haptics"
import { pressable } from "./pressable"
import { RoundButton } from "./RoundButton"
import { Text } from "./Text"
import { opacity, radius, size, space } from "./tokens"
import { themedStyles } from "./theme"

export interface MonthCalendarProps {
  /** The month shown, as `YYYY-MM`. */
  month: CalendarMonth
  onMonthChange(month: CalendarMonth): void
  range: DateRange
  /** A tap picked `day`. */
  onSelect(day: CalendarDay): void
  /** A finger slid onto another day: `range` holds the day it came down on, that one and all between. */
  onSlide(range: DateRange): void
  /** Days after it can't be picked. */
  max?: CalendarDay
  /** The month's name over the days, such as "November 2026". */
  title: string
  /** The seven columns' letters, from Monday. */
  weekdays: readonly string[]
  /** What VoiceOver reads on a day, such as "5 November 2026". */
  dayName(day: CalendarDay): string
  previousLabel: string
  nextLabel: string
}

/**
 * A month of days to pick a range from, with the range's ends on the action gradient. A tap picks a
 * day, and a finger that slides from one day to another picks all of them.
 */
export function MonthCalendar({
  month,
  onMonthChange,
  range,
  onSelect,
  onSlide,
  max,
  title,
  weekdays,
  dayName,
  previousLabel,
  nextLabel,
}: MonthCalendarProps) {
  const styles = useStyles()
  const last = max !== undefined && month >= monthOfDay(max)
  const weeks = monthGrid(month)
  /** The days' own room, 0 until it is laid out. */
  const [grid, setGrid] = useState({ width: 0, height: 0 })
  /** Where the finger came down, until it has gone far enough from there to slide. */
  const tap = useSharedValue<Point | null>(null)
  /** The cell under the finger that slides. */
  const under = useSharedValue(-1)
  /** The slide going on: none from a day that can't be picked. */
  const slide = useRef<Slide>(undefined)
  /** When the last slide ended, or `Infinity` while one goes on. */
  const slidAt = useRef(-Infinity)
  /** A new touch picks again, even when iOS lost the end of the last slide. */
  const onHold = (held: boolean) => {
    if (held) slidAt.current = -Infinity
  }
  const start = (cell: number) => {
    slidAt.current = Infinity
    slide.current = startSlide(month, cell, max)
  }
  const move = (cell: number) => {
    if (!slide.current) return
    const next = moveSlide(slide.current, month, cell, max)
    if (next === slide.current) return
    slide.current = next
    haptic("crossed")
    onSlide(slideRange(next))
  }
  const end = (lifted: boolean) => {
    slidAt.current = Date.now()
    const ended = slide.current
    slide.current = undefined
    if (lifted && ended && !ended.moved) onSelect(ended.start)
  }
  const cellUnder = ({ x, y }: Point) => {
    "worklet"
    return cellAt(x, y, grid.width, grid.height, weeks.length)
  }
  const onMove = (at: Point) => {
    "worklet"
    if (tap.value && !isSliding(tap.value, at)) return
    tap.value = null
    const cell = cellUnder(at)
    if (cell === under.value) return
    under.value = cell
    runOnJS(move)(cell)
  }
  const onStart = (at: Point, from: Point) => {
    "worklet"
    tap.value = from
    under.value = cellUnder(from)
    runOnJS(start)(under.value)
    onMove(at)
  }
  const onEnd = (velocity: number | undefined) => {
    "worklet"
    runOnJS(end)(velocity !== undefined)
  }
  return (
    <View style={styles.calendar}>
      <View style={styles.head}>
        <RoundButton
          icon="chevron-left"
          iconSize={16}
          size={size.sheetButton}
          label={previousLabel}
          onPress={() => onMonthChange(addMonths(month, -1))}
        />
        <Text variant="label" accessibilityRole="header" accessibilityLiveRegion="polite">
          {title}
        </Text>
        <RoundButton
          icon="chevron-right"
          iconSize={16}
          size={size.sheetButton}
          label={nextLabel}
          disabled={last}
          onPress={() => onMonthChange(addMonths(month, 1))}
        />
      </View>
      <View
        style={styles.week}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        {weekdays.map((letter, column) => (
          <Text key={column} variant="fine" tone="secondary" align="center" style={styles.cell}>
            {letter}
          </Text>
        ))}
      </View>
      <Drag
        enabled={grid.width > 0}
        onHold={onHold}
        onStart={onStart}
        onMove={onMove}
        onEnd={onEnd}
      >
        <View style={styles.days} onLayout={({ nativeEvent }) => setGrid(nativeEvent.layout)}>
          {weeks.map((week) => (
            <View key={week.find((day) => day)} style={styles.week}>
              {week.map((day, column) => {
                if (!day) return <View key={column} style={styles.cell} />
                const off = !canPick(day, max)
                const end = day === range.from || day === range.to
                const within = isInRange(day, range)
                return (
                  <Pressable
                    key={day}
                    accessibilityRole="button"
                    accessibilityLabel={dayName(day)}
                    accessibilityState={{ selected: within, disabled: off }}
                    disabled={off}
                    // Keeps Android's sheet still from the finger's first move, before `Drag` has it.
                    blockNativeResponder
                    onPress={() => {
                      if (Date.now() - slidAt.current > SAME_TOUCH) onSelect(day)
                    }}
                    style={({ pressed }) => [
                      styles.cell,
                      styles.day,
                      within && styles.within,
                      end && styles.end,
                      off && styles.off,
                      pressed && pressable.pressed,
                    ]}
                  >
                    <Text variant="chip" align="center" tone={end ? "white" : "primary"}>
                      {String(Number(day.slice(8)))}
                    </Text>
                  </Pressable>
                )
              })}
            </View>
          ))}
        </View>
      </Drag>
    </View>
  )
}

const useStyles = themedStyles(({ color, gradient }) => ({
  calendar: { gap: space[4] },
  head: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  days: { gap: space[4] },
  // Android mirrors the page in a right-to-left language, but not a finger's place.
  week: { direction: "ltr", flexDirection: "row", gap: space[2] },
  cell: { flex: 1 },
  day: { height: size.calendarDay, justifyContent: "center", borderRadius: radius.full },
  within: { backgroundColor: color.control },
  end: { backgroundColor: color.action, backgroundImage: gradient.brand },
  off: { opacity: opacity.off },
}))
