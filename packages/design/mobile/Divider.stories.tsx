import type { Meta, StoryObj } from "@storybook/react-native"
import { Divider } from "./Divider"

const meta = {
  title: "Foundations/Divider",
  component: Divider,
} satisfies Meta<typeof Divider>

export default meta
type Story = StoryObj<typeof meta>

export const Hairline: Story = {}

export const Labeled: Story = { args: { label: "or" } }
