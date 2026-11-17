import type { Meta, StoryObj } from "@storybook/react-vite"
import { PrivacyRating, PrivacyRing } from "@obsidion/web-ds"

const meta = {
  title: "Status & Feedback/PrivacyRating",
  component: PrivacyRating,
} satisfies Meta<typeof PrivacyRating>

export default meta
type Story = StoryObj<typeof meta>

export const High: Story = {
  args: { tones: ["clear", "clear", "clear"], label: "High", chevron: true },
}

export const Medium: Story = {
  args: { tones: ["weak", "weak", "clear"], label: "Medium", chevron: true },
}

export const Low: Story = {
  args: { tones: ["direct", "weak", "clear"], label: "Low", chevron: true },
}

export const Pill: Story = {
  args: {
    tones: ["clear", "clear", "clear"],
    label: "High",
    variant: "pill",
    onClick: () => {},
  },
}

export const PillRingOnly: Story = {
  args: {
    tones: ["weak", "clear", "weak"],
    label: "Medium",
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

/** Every level at every size the wallet draws, from a list row's 16px to the explainer's 56px. */
export const RingSizes: Story = {
  args: { tones: ["clear", "clear", "clear"], label: "High" },
  render: () => (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: "repeat(5, auto)",
        gap: 16,
        alignItems: "center",
      }}
    >
      {(
        [
          ["clear", "clear", "clear"],
          ["clear", "weak", "clear"],
          ["direct", "weak", "clear"],
          ["unknown", "unknown", "unknown"],
          ["mark", "unknown", "unknown"],
        ] as const
      ).flatMap((tones) =>
        [16, 18, 20, 24, 56].map((size) => (
          <PrivacyRing key={tones.join() + size} tones={tones} size={size} />
        )),
      )}
    </div>
  ),
}
