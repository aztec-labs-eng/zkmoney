import type { Meta, StoryObj } from "@storybook/react-native"
import { action } from "storybook/actions"
import { Button } from "./Button"
import { Notice } from "./Notice"

const meta = {
  title: "Status & Feedback/Notice",
  component: Notice,
  args: { icon: "info", title: "Opening your wallet", body: "Passkey confirmed" },
} satisfies Meta<typeof Notice>

export default meta
type Story = StoryObj<typeof meta>

export const News: Story = {}

export const Running: Story = { args: { busy: true } }

export const TitleOnly: Story = { args: { body: undefined } }

export const Centered: Story = {
  args: {
    icon: "check",
    tone: "brand",
    title: "Received $9.29 from @leo",
    body: "Registering @quiet-otter. Waiting for the network to sweep the deposit.",
    busy: true,
    center: true,
  },
}

export const TitleOnlyRunning: Story = {
  args: { icon: "hourglass", title: "Syncing your wallet", body: undefined, busy: true },
}

export const LongWait: Story = {
  args: {
    icon: "hourglass",
    title: "Syncing your wallet",
    aside: "1:12",
    body: "Your first sign-in on this phone reads your history from the network. This can take a few minutes.",
    busy: true,
  },
}

export const Offline: Story = {
  args: {
    icon: "alert",
    tone: "warn",
    title: "zk.money can't reach the network",
    body: "Check your internet connection. Trying again automatically.",
  },
}

export const CompactRunning: Story = {
  args: {
    icon: "info",
    title: "Sending $25.00 to @leo",
    body: "Proving privately…",
    busy: true,
    compact: true,
    sweep: true,
  },
}

export const CompactProgress: Story = {
  args: {
    icon: "info",
    title: "Sending $25.00 to @leo",
    body: "Proving privately…",
    busy: true,
    progress: 0.6,
    compact: true,
    sweep: true,
  },
}

export const CompactDone: Story = {
  args: {
    icon: "check",
    tone: "brand",
    title: "Sent to @leo",
    body: "On its way. You can send again once it's in a block.",
    compact: true,
  },
}

export const Failed: Story = {
  args: {
    icon: "alert",
    tone: "bad",
    title: "No wallet for this passkey",
    body: "Try the passkey you signed up with.",
    children: <Button buttonStyle="secondary" title="Try again" onPress={action("press")} />,
  },
}
