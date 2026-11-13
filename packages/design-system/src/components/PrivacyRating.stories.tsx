import type { Meta, StoryObj } from "@storybook/react-vite"
import { PrivacyRating, PrivacyRing } from "@obsidion/web-ds"

const meta = {
  title: "Status & Feedback/PrivacyRating",
  component: PrivacyRating,
} satisfies Meta<typeof PrivacyRating>

export default meta
type Story = StoryObj<typeof meta>

export const FullyPrivate: Story = {
  args: { tones: ["clear", "clear", "clear"], label: "Fully private", chevron: true },
}

export const SenderPrivacy: Story = {
  args: { tones: ["weak", "weak", "clear"], label: "Sender privacy", chevron: true },
}

export const NoPrivacy: Story = {
  args: { tones: ["direct", "weak", "clear"], label: "No privacy", chevron: true },
}

export const Pill: Story = {
  args: {
    tones: ["clear", "clear", "clear"],
    label: "Fully private",
    variant: "pill",
    onClick: () => {},
  },
}

export const PillRingOnly: Story = {
  args: {
    tones: ["weak", "clear", "weak"],
    label: "Sender privacy",
    variant: "pill",
    hideLabel: true,
    onClick: () => {},
  },
}

export const QuestionGlyphs: Story = {
  args: { tones: ["clear", "clear", "clear"], label: "" },
  render: () => (
    <div style={{ display: "flex", gap: 12 }}>
      <PrivacyRing tones={["mark", "unknown", "unknown"]} size={20} />
      <PrivacyRing tones={["unknown", "mark", "unknown"]} size={20} />
      <PrivacyRing tones={["unknown", "unknown", "mark"]} size={20} />
    </div>
  ),
}
