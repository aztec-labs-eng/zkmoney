import type { Meta, StoryObj } from "@storybook/react-native"
import { action } from "storybook/actions"
import { Button } from "./Button"

const meta = {
  title: "Buttons/Button",
  component: Button,
  args: { title: "Next", onPress: action("press") },
} satisfies Meta<typeof Button>

export default meta
type Story = StoryObj<typeof meta>

export const Primary: Story = {}

export const PrimaryOff: Story = { args: { isDisabled: true } }

export const WithIcon: Story = { args: { icon: "share-forward", title: "Share link" } }

export const Secondary: Story = { args: { buttonStyle: "secondary", title: "Got it" } }

export const SecondaryBusy: Story = {
  args: { buttonStyle: "secondary", title: "Waiting for your passkey…", busy: true },
}

export const SecondaryOff: Story = {
  args: { buttonStyle: "secondary", title: "Got it", isDisabled: true },
}

export const Danger: Story = { args: { buttonStyle: "danger", title: "Cancel link" } }

export const DangerOff: Story = {
  args: { buttonStyle: "danger", title: "Cancel link", isDisabled: true },
}
