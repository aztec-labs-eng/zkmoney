import type { Meta, StoryObj } from "@storybook/react-vite"
import { Callout, PrimaryGradientButton } from "@obsidion/web-ds"

const meta = {
  title: "Status & Feedback/Callout",
  component: Callout,
} satisfies Meta<typeof Callout>

export default meta
type Story = StoryObj<typeof meta>

export const Info: Story = {
  args: {
    tone: "info",
    title: "Heavier requirements",
    children:
      "Finding notes needs a snapshot endpoint and a longer sync. Expect a few minutes on first run.",
  },
}

export const Success: Story = {
  args: {
    tone: "success",
    title: "Already refunded",
    children: "Batch 1 of 4 was refunded earlier. It counts as done and will not run again.",
  },
}

export const Warning: Story = {
  args: {
    tone: "warning",
    title: "This network is frozen",
    children: "v5 stopped producing blocks on 3 Mar. Only refund flows are available here.",
  },
}

export const Danger: Story = {
  args: {
    tone: "danger",
    title: "This burn can never finalize",
    children:
      "It happened after the freeze checkpoint. The notes it burned are covered by the frozen-balance refund instead.",
  },
}

export const WithAction: Story = {
  args: {
    tone: "info",
    title: "Nothing we can do here yet",
    children: "This deposit lives on a chain without a registry deployment.",
    action: (
      <PrimaryGradientButton title="Export diagnostics" buttonStyle="dark" onClick={() => {}} />
    ),
  },
}
