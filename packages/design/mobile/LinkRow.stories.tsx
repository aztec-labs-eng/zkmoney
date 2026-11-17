import type { Meta, StoryObj } from "@storybook/react-native"
import { action } from "storybook/actions"
import { LinkRow } from "./LinkRow"

const meta = {
  title: "Buttons/LinkRow",
  component: LinkRow,
  args: {
    links: [
      { label: "TERMS AND CONDITIONS", onPress: action("terms") },
      { label: "PRIVACY POLICY", onPress: action("privacy") },
    ],
  },
} satisfies Meta<typeof LinkRow>

export default meta
type Story = StoryObj<typeof meta>

export const Legal: Story = {}
