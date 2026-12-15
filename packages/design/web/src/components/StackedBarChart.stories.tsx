import type { Meta, StoryObj } from "@storybook/react-vite"
import { StackedBarChart } from "@obsidion/web-ds"

const years = Array.from({ length: 10 }, (_, i) => {
  const added = 1000 + 1200 * (i + 1)
  const earned = added * 0.019 * (i + 1)
  return { label: `Year ${i + 1}`, values: [added, earned] }
})

const meta = {
  title: "Charts/StackedBarChart",
  component: StackedBarChart,
  args: {
    series: [
      { label: "What you add", tone: "brand" },
      { label: "Earnings", tone: "positive" },
    ],
    bars: years,
    ariaLabel: "Balance by year over 10 years",
    formatValue: (n: number) => `$${Math.round(n).toLocaleString("en-US")}`,
    formatTick: (n: number) => (n === 0 ? "$0" : `$${n / 1000}k`),
  },
  decorators: [(Story) => <div style={{ width: 386, maxWidth: "100%" }}>{Story()}</div>],
} satisfies Meta<typeof StackedBarChart>

export default meta
type Story = StoryObj<typeof meta>

export const Desktop: Story = {}

/** A phone's: shorter, with no value axis. */
export const Phone: Story = {
  args: { size: "sm", formatTick: undefined },
  decorators: [(Story) => <div style={{ width: 336 }}>{Story()}</div>],
}

/** Twelve months, the one-year horizon. */
export const Months: Story = {
  args: {
    bars: ["Dec", "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov"].map(
      (label, i) => ({ label, values: [1000 + 100 * (i + 1), 3 * (i + 1) * (i + 1)] }),
    ),
  },
}
