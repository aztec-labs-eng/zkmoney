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

/** Still running, as "Sending…" (Figma 2601:52619). */
export const Progress: Story = { args: { state: "progress", label: "In progress" } }

/** Failed, as "Failed · 09:12". */
export const Failed: Story = { args: { state: "failed", label: "Failed" } }

/** Waits on the user, as a deposit that needs a manual sweep. */
export const Waiting: Story = { args: { state: "waiting", label: "Waiting on you" } }

/** A cross-chain avatar's direction, as a withdrawal to Ethereum. */
export const Brand: Story = { args: { state: "brand", icon: "tray-withdraw" } }

/** Needs recovering, as a Savings move left stranded (Paper p-7-0 c24LX). */
export const Recovery: Story = { args: { state: "recovery", label: "Needs recovery" } }
