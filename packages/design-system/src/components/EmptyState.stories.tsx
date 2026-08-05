import type { Meta, StoryObj } from "@storybook/react-vite"
import { EmptyState, PrimaryGradientButton } from "@obsidion/web-ds"

const meta = {
  title: "Status & Feedback/EmptyState",
  component: EmptyState,
} satisfies Meta<typeof EmptyState>

export default meta
type Story = StoryObj<typeof meta>

export const Basic: Story = {
  args: {
    title: "No deposits found",
    body: "Run a scan from Overview to look for stuck deposits across every network version.",
  },
}

export const WithAction: Story = {
  args: {
    icon: "tray-deposit",
    title: "Nothing here yet",
    body: "Scan your accounts to populate this list.",
    action: <PrimaryGradientButton title="Scan my accounts" onClick={() => {}} />,
  },
}

export const Compact: Story = {
  args: {
    compact: true,
    title: "Nothing found on v4, v6",
  },
}
