import { useState } from "react"
import type { Meta, StoryObj } from "@storybook/react-vite"
import { MonthCalendar, nextRange } from "@obsidion/web-ds"
import type { DateRange, MonthCalendarProps } from "@obsidion/web-ds"

const meta = {
  title: "Navigation/MonthCalendar",
  component: MonthCalendar,
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 298 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof MonthCalendar>

export default meta
type Story = StoryObj<typeof meta>

const base = {
  month: "2026-11",
  onMonthChange: () => {},
  range: { from: "2026-11-01", to: "2026-11-13" },
  onSelect: () => {},
  max: "2026-11-13",
  today: "2026-11-13",
  previousMonthLabel: "Previous month",
  nextMonthLabel: "Next month",
  ariaLabel: "Custom range",
}

function Interactive(args: MonthCalendarProps) {
  const [month, setMonth] = useState(args.month)
  const [range, setRange] = useState<DateRange>(args.range)
  return (
    <MonthCalendar
      {...args}
      month={month}
      onMonthChange={setMonth}
      range={range}
      onSelect={(day) => setRange((current) => nextRange(current, day))}
    />
  )
}

export const CustomRange: Story = {
  args: { ...base, locale: "en-GB" },
  render: (args) => <Interactive {...args} />,
}

export const French: Story = {
  args: {
    ...base,
    locale: "fr-FR",
    previousMonthLabel: "Mois précédent",
    nextMonthLabel: "Mois suivant",
    ariaLabel: "Période personnalisée",
  },
  render: (args) => <Interactive {...args} />,
}
