import type { Meta, StoryObj } from "@storybook/react-native"
import { action } from "storybook/actions"
import { RoundButton } from "./RoundButton"

const meta = {
  title: "Buttons/RoundButton",
  component: RoundButton,
  args: { icon: "close", label: "Close", onPress: action("press") },
} satisfies Meta<typeof RoundButton>

export default meta
type Story = StoryObj<typeof meta>

export const Glass: Story = {}

export const Big: Story = {
  args: { big: true, tone: "brand", icon: "person", iconSize: 24, label: "Open menu" },
}

export const Off: Story = { args: { disabled: true } }

export const Small: Story = {
  args: { size: 28, icon: "close", iconSize: 14, label: "Dismiss" },
}

export const Unread: Story = {
  args: { big: true, icon: "bell", iconSize: 24, label: "Notifications, 3 new", dot: true },
}

export const FiltersOn: Story = {
  args: { icon: "equalizer-line", label: "Filters, 2 applied", dot: true },
}

export const LiquidGlass: Story = {
  args: { big: true, icon: "qr-code", iconSize: 24, label: "Scan", glass: true },
}
