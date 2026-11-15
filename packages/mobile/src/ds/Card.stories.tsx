import type { Meta, StoryObj } from "@storybook/react-native"
import { Card } from "./Card"
import { Text } from "./Text"
import { space } from "./tokens"

const meta = {
  title: "Foundations/Card",
  component: Card,
  args: {
    style: { padding: space[16], gap: space[8] },
    children: [
      <Text key="title" variant="bodyBold">
        Send
      </Text>,
      <Text key="line" variant="caption" tone="secondary">
        A page's panel, on the glow.
      </Text>,
    ],
  },
} satisfies Meta<typeof Card>

export default meta
type Story = StoryObj<typeof meta>

export const Glass: Story = {}

export const Surface: Story = {
  args: {
    tone: "surface",
    children: [
      <Text key="title" variant="label">
        Transactions
      </Text>,
      <Text key="line" variant="caption" tone="secondary">
        Home's card of recent rows.
      </Text>,
    ],
  },
}

export const Sheet: Story = {
  args: {
    tone: "sheet",
    style: { alignItems: "center", padding: space[24], gap: space[16] },
    children: <Text variant="stage">Signing in…</Text>,
  },
}
