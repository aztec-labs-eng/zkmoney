import type { Meta, StoryObj } from "@storybook/react-native"
import { DetailRows } from "./DetailRows"

const meta = {
  title: "Rows & Lists/DetailRows",
  component: DetailRows,
  args: {
    rows: [
      ["Amount", "$5.00"],
      ["Fee", "Free"],
      ["Expiry", "30 days"],
      ["From", "@alice"],
      ["Recipient", "Needs a zk.money account"],
    ],
  },
} satisfies Meta<typeof DetailRows>

export default meta
type Story = StoryObj<typeof meta>

export const Review: Story = {}

export const OneRow: Story = { args: { rows: [["Fee", "Free"]] } }
