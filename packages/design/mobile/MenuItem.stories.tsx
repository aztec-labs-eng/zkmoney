import type { Meta, StoryObj } from "@storybook/react-native"
import { action } from "storybook/actions"
import { MenuItem } from "./MenuItem"

const meta = {
  title: "Rows & Lists/MenuItem",
  component: MenuItem,
  args: { icon: "home", label: "Home", onPress: action("press") },
} satisfies Meta<typeof MenuItem>

export default meta
type Story = StoryObj<typeof meta>

export const Idle: Story = {}

export const Active: Story = { args: { active: true } }

export const Off: Story = { args: { disabled: true } }

export const Busy: Story = { args: { icon: "logout", label: "Log out", busy: true } }
