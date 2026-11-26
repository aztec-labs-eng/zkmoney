import type { Meta, StoryObj } from "@storybook/react-native"
import { Card } from "./Card"
import { Text } from "./Text"
import { space } from "./tokens"

const meta = {
  title: "Foundations/Card",
  component: Card,
  args: {
    padding: space[16],
    style: { gap: space[4] },
    children: [
      <Text key="title" variant="label">
        Send a paylink
      </Text>,
      <Text key="line" variant="caption" tone="secondary">
        A tile that lifts its content off the page.
      </Text>,
    ],
  },
} satisfies Meta<typeof Card>

export default meta
type Story = StoryObj<typeof meta>

export const Tile: Story = {}

export const Signing: Story = {
  args: {
    padding: space[24],
    style: { alignItems: "center", gap: space[16] },
    children: <Text variant="stage">Signing in…</Text>,
  },
}
