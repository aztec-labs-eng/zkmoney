import { useState } from "react"
import type { Meta, StoryObj } from "@storybook/react-vite"
import { ActiveFilters, type ActiveFiltersProps } from "@obsidion/web-ds"

const meta = {
  title: "Navigation/ActiveFilters",
  component: ActiveFilters,
} satisfies Meta<typeof ActiveFilters>

export default meta
type Story = StoryObj<typeof meta>

const applied: readonly { value: string; label: string }[] = [
  { value: "savings", label: "Savings" },
  { value: "earnings", label: "Earnings" },
  { value: "30d", label: "Last 30 days" },
]

const args = {
  items: applied,
  onRemove: () => {},
  removeLabel: (label: string) => `Remove ${label}`,
  clearLabel: "Clear all",
  onClear: () => {},
  ariaLabel: "Applied filters",
}

function Applied(props: ActiveFiltersProps<string>) {
  const [items, setItems] = useState(applied)
  return (
    <ActiveFilters
      {...props}
      items={items}
      onRemove={(value) => setItems(items.filter((item) => item.value !== value))}
      onClear={() => setItems([])}
    />
  )
}

/** Under the page header on desktop: "Clear all" ends the row. */
export const Desktop: Story = {
  args,
  render: (props) => (
    <div style={{ width: 820, maxWidth: "100%" }}>
      <Applied {...props} />
    </div>
  ),
}

/** On a phone the row wraps and "Clear all" takes its own line. */
export const Phone: Story = {
  args,
  render: (props) => (
    <div style={{ width: 370 }}>
      <Applied {...props} />
    </div>
  ),
}
