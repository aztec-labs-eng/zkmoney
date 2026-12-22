import type { Meta, StoryObj } from "@storybook/react-vite"
import { TileBadge } from "@obsidion/web-ds"

const meta = {
  title: "Status & Feedback/TileBadge",
  component: TileBadge,
  decorators: [
    (Story) => (
      <span
        style={{
          position: "relative",
          display: "inline-flex",
          width: 44,
          height: 44,
          borderRadius: 9999,
          background: "rgba(168, 204, 245, 0.14)",
        }}
      >
        {Story()}
      </span>
    ),
  ],
} satisfies Meta<typeof TileBadge>

export default meta
type Story = StoryObj<typeof meta>

export const Progress: Story = { args: { state: "progress", label: "In progress" } }

export const Failed: Story = { args: { state: "failed", label: "Failed" } }

export const Waiting: Story = { args: { state: "waiting", label: "Waiting on you" } }

export const Brand: Story = { args: { state: "brand", icon: "tray-withdraw" } }

export const Recovery: Story = { args: { state: "recovery", label: "Needs recovery" } }
