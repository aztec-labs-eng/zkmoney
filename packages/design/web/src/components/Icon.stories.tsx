import type { Meta, StoryObj } from "@storybook/react-vite"
import { Icon } from "@obsidion/web-ds"

const meta = {
  title: "Foundations/Icon",
  component: Icon,
  args: { name: "arrow-up-right" },
} satisfies Meta<typeof Icon>

export default meta
type Story = StoryObj<typeof meta>

const NAMES = [
  "arrow-up-right",
  "arrow-down-left",
  "scan",
  "qr-code",
  "question-circle",
  "wallet",
  "bank",
  "wallet",
  "edit-box-line",
  "link",
  "link-unlink",
  "plus",
  "search",
  "bell",
  "lock",
  "key",
  "passkey",
  "security-key",
  "person",
  "chat-bubble",
  "check-circle",
  "alert-triangle",
  "clock",
  "copy",
  "copy",
  "arrow-square-out",
  "trash",
]

export const Glyphs: Story = {
  render: () => (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 16, width: 380 }}>
      {NAMES.map((n) => (
        <div
          key={n}
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: 4,
            width: 56,
          }}
        >
          <Icon name={n} size={20} color="#fff" />
          <span style={{ fontSize: 10, color: "#BFC2D7" }}>{n}</span>
        </div>
      ))}
    </div>
  ),
}

/** Remix line glyphs the shell navigation and its pages use. */
const SHELL_NAMES = [
  "house",
  "wallet",
  "plus",
  "chart-line-up",
  "coins",
  "safe-line",
  "clock-counter-clockwise",
  "address-book",
  "heart-fill",
  "bell",
  "qr-code",
  "eye",
  "arrow-down",
  "arrow-up-right",
  "arrows-down-up",
  "arrow-down-left",
  "arrow-line-right",
  "search",
  "chevron-down",
  "chevron-up",
]

export const ShellGlyphs: Story = {
  render: () => (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 16, width: 420 }}>
      {SHELL_NAMES.map((n) => (
        <div
          key={n}
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: 4,
            width: 72,
          }}
        >
          <Icon name={n} size={20} color="var(--ink)" />
          <span style={{ fontSize: 10, color: "var(--text-secondary)" }}>{n}</span>
        </div>
      ))}
    </div>
  ),
}

export const AccentColors: Story = {
  render: () => (
    <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
      <Icon name="check-circle" size={20} color="#56E79D" />
      <Icon name="clock" size={20} color="#EED04E" />
      <Icon name="alert-triangle" size={20} color="#F5A524" />
      <Icon name="x-octagon" size={20} color="#FE708B" />
    </div>
  ),
}
