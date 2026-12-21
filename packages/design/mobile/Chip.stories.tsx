import type { Meta, StoryObj } from "@storybook/react-native"
import { useState } from "react"
import { action } from "storybook/actions"
import { Chip, ChipRow } from "./Chip"

const FILTERS = ["All", "Sent", "Received", "Pending"] as const

function Filters() {
  const [on, setOn] = useState<(typeof FILTERS)[number]>("All")
  return (
    <ChipRow>
      {FILTERS.map((filter) => (
        <Chip key={filter} label={filter} active={filter === on} onPress={() => setOn(filter)} />
      ))}
    </ChipRow>
  )
}

const meta = {
  title: "Navigation/Chip",
  component: Chip,
  args: { label: "Sent", active: false, onPress: action("press") },
} satisfies Meta<typeof Chip>

export default meta
type Story = StoryObj<typeof meta>

export const Idle: Story = {}

export const Active: Story = { args: { label: "All", active: true } }

export const Disabled: Story = { args: { label: "$15", disabled: true } }

export const Row: Story = { render: () => <Filters /> }
