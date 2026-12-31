import type { Meta, StoryObj } from "@storybook/react-native"
import { useState } from "react"
import { nextRange, type DateRange } from "./calendarRange"
import { MonthCalendar } from "./MonthCalendar"

function Picker({ initial }: { initial: DateRange }) {
  const [month, setMonth] = useState("2026-11")
  const [range, setRange] = useState(initial)
  return (
    <MonthCalendar
      month={month}
      onMonthChange={setMonth}
      range={range}
      onSelect={(day) => setRange(nextRange(range, day))}
      onSlide={setRange}
      max="2026-11-20"
      title={month}
      weekdays={["M", "T", "W", "T", "F", "S", "S"]}
      dayName={(day) => day}
      previousLabel="Previous month"
      nextLabel="Next month"
    />
  )
}

const meta = {
  title: "Navigation/MonthCalendar",
  component: Picker,
  args: { initial: {} },
} satisfies Meta<typeof Picker>

export default meta
type Story = StoryObj<typeof meta>

export const Empty: Story = {}

export const Range: Story = { args: { initial: { from: "2026-11-01", to: "2026-11-13" } } }
