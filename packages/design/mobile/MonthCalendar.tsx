import { Pressable, View } from "react-native"
import {
  addMonths,
  isInRange,
  monthGrid,
  monthOfDay,
  type CalendarDay,
  type CalendarMonth,
  type DateRange,
} from "./calendarRange"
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
  onSelect(day: CalendarDay): void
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

/** A month of days to pick a range from, with the range's ends on the action gradient. */
export function MonthCalendar({
  month,
  onMonthChange,
  range,
  onSelect,
  max,
  title,
  weekdays,
  dayName,
  previousLabel,
  nextLabel,
}: MonthCalendarProps) {
  const styles = useStyles()
  const last = max !== undefined && month >= monthOfDay(max)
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
      {monthGrid(month).map((week) => (
        <View key={week.find((day) => day)} style={styles.week}>
          {week.map((day, column) => {
            if (!day) return <View key={column} style={styles.cell} />
            const off = max !== undefined && day > max
            const end = day === range.from || day === range.to
            const within = isInRange(day, range)
            return (
              <Pressable
                key={day}
                accessibilityRole="button"
                accessibilityLabel={dayName(day)}
                accessibilityState={{ selected: within, disabled: off }}
                disabled={off}
                onPress={() => onSelect(day)}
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
  )
}

const useStyles = themedStyles(({ color, gradient }) => ({
  calendar: { gap: space[4] },
  head: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  week: { flexDirection: "row", gap: space[2] },
  cell: { flex: 1 },
  day: { height: size.calendarDay, justifyContent: "center", borderRadius: radius.full },
  within: { backgroundColor: color.control },
  end: { backgroundColor: color.action, backgroundImage: gradient.brand },
  off: { opacity: opacity.off },
}))
