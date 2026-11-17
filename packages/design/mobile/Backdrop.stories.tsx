import type { Meta, StoryObj } from "@storybook/react-native"
import { Backdrop } from "./Backdrop"

const meta = {
  title: "Backgrounds/Backdrop",
  component: Backdrop,
  parameters: { layout: "fullscreen" },
  args: { kind: "shell" },
} satisfies Meta<typeof Backdrop>

export default meta
type Story = StoryObj<typeof meta>

export const Shell: Story = {}

export const Landing: Story = { args: { kind: "landing" } }
