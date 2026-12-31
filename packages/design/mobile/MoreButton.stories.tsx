import type { Meta, StoryObj } from "@storybook/react-native"
import { action } from "storybook/actions"
import { MoreButton } from "./MoreButton"

const meta = {
  title: "Buttons/MoreButton",
  component: MoreButton,
  args: { label: "View all", onPress: action("press") },
} satisfies Meta<typeof MoreButton>

export default meta
type Story = StoryObj<typeof meta>

export const ViewAll: Story = {}
