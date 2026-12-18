import type { Meta, StoryObj } from "@storybook/react-native"
import { action } from "storybook/actions"
import { Callout } from "./Callout"
import { Text } from "./Text"

const meta = {
  title: "Status & Feedback/Callout",
  component: Callout,
  args: { title: "Request not delivered", body: "@leo didn't get it. Try again in a moment." },
} satisfies Meta<typeof Callout>

const tryAgain = { title: "Try again", onPress: action("try again") }

export default meta
type Story = StoryObj<typeof meta>

export const Failure: Story = { args: { actions: [tryAgain] } }

export const FailureWithReport: Story = {
  args: {
    icon: "key",
    title: "That passkey isn't for this account",
    body: "Use the passkey you logged in with, then try again.",
    actions: [tryAgain, { title: "Report", onPress: action("report") }],
  },
}

export const Reported: Story = {
  args: {
    actions: [tryAgain],
    children: <Text variant="caption">Report sent</Text>,
  },
}

export const Wait: Story = {
  args: {
    tone: "warn",
    title: "Can't reach the network",
    body: "Check your connection, then try again.",
  },
}

export const WaitWithSettings: Story = {
  args: {
    tone: "warn",
    title: "Set a screen lock first",
    body: "Passkeys need a screen lock on this phone.",
    actions: [{ title: "Open Settings", onPress: action("open settings") }],
  },
}

export const Result: Story = {
  args: {
    tone: "neutral",
    title: "This contact can't receive requests yet",
    body: "Share a request link from Receive instead.",
    actions: [{ title: "Open Receive", onPress: action("open receive") }],
  },
}

export const Opens: Story = {
  args: {
    compact: true,
    title: "Money not sent",
    body: "Your $25.00 to @leo didn't go through.",
    onPress: action("open"),
  },
}

export const OpensWhileItWaits: Story = {
  args: {
    tone: "warn",
    compact: true,
    title: "Not confirmed yet",
    body: "Your $25.00 to @leo is still on its way. New payments wait for it.",
    onPress: action("open"),
  },
}

export const TitleOnly: Story = {
  args: { compact: true, title: "Log out didn't finish", body: undefined },
}
