import type { Meta, StoryObj } from "@storybook/react-native"
import { action } from "storybook/actions"
import { DetailRows } from "./DetailRows"
import { HashLink } from "./HashLink"
import { StatusBadge } from "./StatusBadge"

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

export const Transaction: Story = {
  args: {
    rows: [
      ["Amount", "$18.00"],
      ["Date", "Today, 12:00"],
      {
        label: "Tx hash",
        value: (
          <HashLink
            hash="0x1f3a9c0e5b7d2468ace013579bdf2468ace013579bdf2468ace013579bd0e5b"
            onPress={action("open")}
          />
        ),
        spoken: "0x1f3...0e5b",
      },
      "divider",
      { label: "Status", value: <StatusBadge label="Claimed" tone="paid" />, spoken: "Claimed" },
    ],
  },
}

export const Pending: Story = {
  args: {
    rows: [
      ["Amount", "$18.00"],
      ["Date", "--"],
      ["Tx hash", "--"],
      "divider",
      { label: "Status", value: <StatusBadge label="Pending" tone="pending" />, spoken: "Pending" },
    ],
  },
}
