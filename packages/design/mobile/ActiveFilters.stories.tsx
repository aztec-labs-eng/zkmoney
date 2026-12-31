import type { Meta, StoryObj } from "@storybook/react-native"
import { action } from "storybook/actions"
import { ActiveFilters } from "./ActiveFilters"

const meta = {
  title: "Navigation/ActiveFilters",
  component: ActiveFilters,
  args: {
    labels: ["Savings", "Moves", "Last 30 days"],
    removeLabel: (label) => `Remove ${label}`,
    clearLabel: "Clear all",
    onRemove: action("remove"),
    onClear: action("clear"),
  },
} satisfies Meta<typeof ActiveFilters>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {}
