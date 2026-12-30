import type { Meta, StoryObj } from "@storybook/react-native"
import { action } from "storybook/actions"
import { EntryCard } from "./EntryCard"

const meta = {
  title: "Rows & Lists/EntryCard",
  component: EntryCard,
  args: {
    icon: "arrows-down-up",
    title: "Requests",
    subtitle: "Ask for money and see what's owed.",
    count: 2,
    countLabel: "2 waiting on you",
    onPress: action("press"),
  },
} satisfies Meta<typeof EntryCard>

export default meta
type Story = StoryObj<typeof meta>

export const Waiting: Story = {}

export const NothingWaiting: Story = { args: { count: 0 } }

export const Paylinks: Story = {
  args: {
    icon: "link",
    title: "Paylinks",
    subtitle: "Money you sent by paylink, not claimed yet.",
    count: 3,
    countLabel: "3 unclaimed paylinks",
  },
}
