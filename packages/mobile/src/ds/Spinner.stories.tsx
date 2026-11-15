import type { Meta, StoryObj } from "@storybook/react-native"
import { GradientSpinner, RingSpinner } from "./Spinner"

const meta = {
  title: "Status & Feedback/Spinner",
  component: GradientSpinner,
} satisfies Meta<typeof GradientSpinner>

export default meta
type Story = StoryObj<typeof meta>

export const Gradient: Story = {}

export const GradientLarge: Story = { args: { size: 44 } }

export const Ring: Story = { render: () => <RingSpinner /> }
