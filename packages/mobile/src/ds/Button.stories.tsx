import type { Meta, StoryObj } from "@storybook/react-native"
import { action } from "storybook/actions"
import { Button } from "./Button"

const meta = {
  title: "Buttons/Button",
  component: Button,
  args: { label: "Next", onPress: action("press") },
} satisfies Meta<typeof Button>

export default meta
type Story = StoryObj<typeof meta>

export const Primary: Story = {}

export const PrimaryOff: Story = { args: { disabled: true } }

export const WithIcon: Story = { args: { icon: "share-forward", label: "Share link" } }

export const Secondary: Story = { args: { kind: "secondary", label: "Got it" } }

export const SecondaryOff: Story = { args: { kind: "secondary", label: "Got it", disabled: true } }
