import type { Meta, StoryObj } from "@storybook/react-vite"
import { PrimaryGradientButton } from "@obsidion/web-ds"

const meta = {
  title: "Buttons/PrimaryGradientButton",
  component: PrimaryGradientButton,
} satisfies Meta<typeof PrimaryGradientButton>

export default meta
type Story = StoryObj<typeof meta>

export const Primary: Story = {
  args: { title: "Continue", trailingIcon: "arrow-right" },
}

export const Secondary: Story = {
  args: {
    title: "Button",
    buttonStyle: "secondary",
    leadingIcon: "arrow-left",
    trailingIcon: "arrow-right",
  },
}

export const Loading: Story = {
  args: { title: "Continue", isLoading: true },
}

export const Disabled: Story = {
  args: { title: "Continue", trailingIcon: "arrow-right", isDisabled: true },
}

export const Danger: Story = {
  args: { title: "Cancel paylink", buttonStyle: "danger" },
}

export const Plain: Story = {
  args: { title: "Close", buttonStyle: "plain" },
}
