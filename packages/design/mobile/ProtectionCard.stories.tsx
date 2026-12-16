import type { Meta, StoryObj } from "@storybook/react-native"
import { ProtectionCard } from "./ProtectionCard"

const meta = {
  title: "Status & Feedback/ProtectionCard",
  component: ProtectionCard,
  args: {
    level: "good",
    title: "Account protection",
    levelLabel: "Good",
    children:
      "Your passkey syncs across your devices. If you lose access to your password manager, you lose access to your account.",
  },
} satisfies Meta<typeof ProtectionCard>

export default meta
type Story = StoryObj<typeof meta>

export const Good: Story = {}

export const Excellent: Story = {
  args: {
    level: "excellent",
    levelLabel: "Excellent",
    children:
      "Your account has 2 keys. If you lose this phone, your sign-up passkey opens your account. If you lose access to your password manager, this phone still does.",
  },
}

export const Poor: Story = {
  args: {
    level: "poor",
    levelLabel: "Poor",
    children: "Your only passkey is on this security key. Lose it and you lose your account.",
  },
}
