import type { Meta, StoryObj } from "@storybook/react-native"
import { AztecMark } from "./AztecMark"
import { EmptyState } from "./EmptyState"
import { MarkStack } from "./MarkStack"

const meta = {
  title: "Status & Feedback/EmptyState",
  component: EmptyState,
  args: {
    icon: "person",
    title: "No contacts yet",
    body: "Add contacts by searching for your friends @tags",
  },
} satisfies Meta<typeof EmptyState>

export default meta
type Story = StoryObj<typeof meta>

export const Contacts: Story = {}

export const Chat: Story = {
  args: { icon: "history-clock", title: "No transactions yet", body: "Send funds" },
}

/** What is coming to a section, with its marks in the disc's place. */
export const Coming: Story = {
  args: {
    icon: undefined,
    art: (
      <MarkStack
        label="Aztec, stocks, commodities and more"
        marks={[{ art: <AztecMark /> }, { icon: "buildings" }, { icon: "gold-bars" }]}
      />
    ),
    title: "More coming soon",
    body: "Stocks, commodities and more are on their way to Investments.",
  },
}
