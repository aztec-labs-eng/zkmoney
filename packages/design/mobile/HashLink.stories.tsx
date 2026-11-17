import type { Meta, StoryObj } from "@storybook/react-native"
import { action } from "storybook/actions"
import { HashLink } from "./HashLink"

const meta = {
  title: "Buttons/HashLink",
  component: HashLink,
  args: {
    hash: "0x1f3a9c0e5b7d2468ace013579bdf2468ace013579bdf2468ace013579bd0e5b",
    onPress: action("open"),
  },
} satisfies Meta<typeof HashLink>

export default meta
type Story = StoryObj<typeof meta>

export const TxHash: Story = {}

export const Short: Story = { args: { hash: "0x1f3a9c0e" } }
