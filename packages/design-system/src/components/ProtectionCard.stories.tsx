import type { Meta, StoryObj } from "@storybook/react-vite"
import { ProtectionCard } from "@obsidion/web-ds"

const meta = {
  title: "Cards/ProtectionCard",
  component: ProtectionCard,
  decorators: [
    (Story) => (
      <div
        style={{ width: 392, padding: 24, borderRadius: 24, background: "var(--surface-sheet)" }}
      >
        {Story()}
      </div>
    ),
  ],
} satisfies Meta<typeof ProtectionCard>

export default meta
type Story = StoryObj<typeof meta>

export const Poor: Story = {
  args: {
    level: "poor",
    title: "Account protection",
    levelLabel: "Poor",
    defaultOpen: true,
    children: "Your only passkey is on this security key. Lose it and you lose your account.",
  },
}

export const Good: Story = {
  args: {
    level: "good",
    title: "Account protection",
    levelLabel: "Good",
    defaultOpen: true,
    children:
      "Your passkey syncs across your devices. If you lose access to Apple Passwords, you lose access to your account.",
  },
}

export const Excellent: Story = {
  args: {
    level: "excellent",
    title: "Account protection",
    levelLabel: "Excellent",
    defaultOpen: true,
    children:
      "You have 2 passkeys. If you lose one, use the other. Each needs your face or fingerprint to use.",
  },
}

export const PoorPill: Story = { args: { ...Poor.args, pill: true } }

export const GoodPill: Story = { args: { ...Good.args, pill: true } }

export const ExcellentPill: Story = { args: { ...Excellent.args, pill: true } }

export const Flush: Story = { args: { ...Poor.args, pill: true, flush: true } }

export const Collapsed: Story = { args: { ...Good.args, defaultOpen: false } }
