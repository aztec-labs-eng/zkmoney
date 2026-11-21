import type { Meta, StoryObj } from "@storybook/react-native"
import { Card } from "./Card"
import { StepList } from "./StepList"
import { space } from "./tokens"

const meta = {
  title: "Status & Feedback/StepList",
  component: StepList,
  decorators: [
    (Story) => (
      <Card padding={space[20]}>
        <Story />
      </Card>
    ),
  ],
  args: {
    steps: [
      { id: "start", label: "Starting zk.money", state: "now" },
      { id: "passkey", label: "Waiting for your passkey", state: "now" },
      { id: "find", label: "Finding your account", state: "next" },
      { id: "open", label: "Opening your wallet", state: "next" },
      { id: "read", label: "Reading your balance and activity", state: "next" },
    ],
  },
} satisfies Meta<typeof StepList>

export default meta
type Story = StoryObj<typeof meta>

/** Two steps run at once: the wallet starts while the passkey is asked. */
export const TwoRunning: Story = {}

export const HeldUp: Story = {
  args: {
    steps: [
      { id: "start", label: "zk.money started", state: "done" },
      { id: "passkey", label: "Passkey confirmed", state: "done" },
      {
        id: "find",
        label: "Finding your account",
        state: "warn",
        aside: "0:24",
        detail: "The network is slow to answer. Still trying.",
      },
      { id: "open", label: "Opening your wallet", state: "next" },
      { id: "read", label: "Reading your balance and activity", state: "next" },
    ],
  },
}

export const LongStep: Story = {
  args: {
    steps: [
      { id: "start", label: "zk.money started", state: "done" },
      { id: "passkey", label: "Passkey confirmed", state: "done" },
      { id: "find", label: "Found @maya", state: "done" },
      { id: "open", label: "Wallet opened", state: "done" },
      {
        id: "read",
        label: "Reading your balance and activity",
        state: "now",
        aside: "1:12",
        detail:
          "Your first sign-in on this phone reads your history from the network. This can take a few minutes.",
      },
    ],
  },
}
