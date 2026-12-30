import type { Meta, StoryObj } from "@storybook/react-native"
import { action } from "storybook/actions"
import { ActivityRow } from "./ActivityRow"
import { ActivityRowSkeleton } from "./ActivityRowSkeleton"
import { RowGroup } from "./RowGroup"

const meta = {
  title: "Rows & Lists/RowGroup",
  component: RowGroup,
  args: {
    children: [
      <ActivityRow
        key="move"
        counterparty="USDC vault"
        detail="Moved from Wallet"
        timestamp="12:24"
        amount="$2,259.50"
        icon="arrow-up-right"
        coin="USDC"
        onPress={action("press")}
      />,
      <ActivityRow
        key="received"
        counterparty="@bo"
        timestamp="09:12"
        amount="+$24.00"
        tone="in"
        icon="arrow-down-left"
        onPress={action("press")}
      />,
    ],
  },
} satisfies Meta<typeof RowGroup>

export default meta
type Story = StoryObj<typeof meta>

export const Day: Story = {}

export const Loading: Story = { args: { children: <ActivityRowSkeleton rows={3} /> } }
