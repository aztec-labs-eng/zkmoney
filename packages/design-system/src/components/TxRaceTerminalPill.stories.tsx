import type { Meta, StoryObj } from "@storybook/react-vite"
import { TxRaceTerminalPill } from "@obsidion/web-ds"

const meta = {
  title: "Status & Feedback/TxRaceTerminalPill",
  component: TxRaceTerminalPill,
} satisfies Meta<typeof TxRaceTerminalPill>

export default meta
type Story = StoryObj<typeof meta>

export const Cancelled: Story = {
  args: { variant: "minedAsReplacement", flow: "send" },
}

export const WentThroughAnyway: Story = {
  args: { variant: "minedAsOriginal", flow: "send", onLinkClick: () => {} },
}

export const BothFailed: Story = {
  args: { variant: "bothFailed", onLinkClick: () => {} },
}

export const NetworkError: Story = {
  args: { variant: "submitRejected", onLinkClick: () => {} },
}

export const CheckingOutcome: Story = {
  args: { variant: "nullifierConflict" },
}

export const StillPending: Story = {
  args: { variant: "stillPending" },
}
