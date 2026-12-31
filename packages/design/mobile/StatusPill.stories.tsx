import type { Meta, StoryObj } from "@storybook/react-native"
import { StatusPill } from "./StatusPill"

const meta = {
  title: "Status & Feedback/StatusPill",
  component: StatusPill,
  args: { label: "Connecting to zk.money…", busy: true },
} satisfies Meta<typeof StatusPill>

export default meta
type Story = StoryObj<typeof meta>

export const Connecting: Story = {}

export const Closed: Story = {
  args: { label: "You closed the passkey prompt.", icon: "info", busy: false },
}

export const OnItsWay: Story = {
  args: { label: "+$1,000.00 on its way", icon: "circle-notch", tone: "pending", busy: false },
}

export const Failed: Story = {
  args: { label: "Failed", icon: "x-bold", tone: "failed", busy: false },
}

export const Offline: Story = {
  args: {
    label: "Can't reach the network. Trying again automatically.",
    icon: "alert",
    tone: "warn",
    busy: false,
  },
}
