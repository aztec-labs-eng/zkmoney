import type { Meta, StoryObj } from "@storybook/react-native"
import { Text } from "./Text"

const meta = {
  title: "Foundations/Text",
  component: Text,
  args: { children: "Send funds to anyone with a zk.money account." },
} satisfies Meta<typeof Text>

export default meta
type Story = StoryObj<typeof meta>

export const Body: Story = {}

export const Title: Story = { args: { variant: "title", children: "Send via paylink" } }

export const Secondary: Story = { args: { tone: "secondary" } }

export const Failure: Story = { args: { tone: "bad", children: "Not enough available" } }

export const Centered: Story = { args: { variant: "caption", align: "center" } }
