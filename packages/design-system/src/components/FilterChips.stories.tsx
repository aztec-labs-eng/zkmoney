import { useState } from "react"
import type { Meta, StoryObj } from "@storybook/react-vite"
import { FilterChips } from "@obsidion/web-ds"

const meta = {
  title: "Navigation/FilterChips",
  component: FilterChips,
} satisfies Meta<typeof FilterChips>

export default meta
type Story = StoryObj<typeof meta>

const options = [
  { value: "all", label: "All" },
  { value: "wallet", label: "Wallet" },
  { value: "savings", label: "Savings" },
  { value: "requests", label: "Requests" },
]

export const Activity: Story = {
  args: { options, value: "all", onChange: () => {}, ariaLabel: "Filter activity" },
  render: (args) => {
    const [value, setValue] = useState(args.value)
    return <FilterChips {...args} value={value} onChange={setValue} />
  },
}
