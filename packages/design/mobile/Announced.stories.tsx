import type { Meta, StoryObj } from "@storybook/react-native"
import { Announced } from "./Announced"

const meta = {
  title: "Status & Feedback/Announced",
  component: Announced,
  args: { children: "Not enough available", variant: "caption", tone: "bad" },
} satisfies Meta<typeof Announced>

export default meta
type Story = StoryObj<typeof meta>

export const Error: Story = {}

export const Notice: Story = {
  args: { children: "This phone kept the last account's data.", variant: "body", tone: "warn" },
}
