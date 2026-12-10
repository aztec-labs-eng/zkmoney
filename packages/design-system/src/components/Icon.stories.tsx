import type { Meta, StoryObj } from "@storybook/react-vite"
import { Icon } from "@obsidion/web-ds"

const meta = {
  title: "Foundations/Icon",
  component: Icon,
  args: { name: "send" },
} satisfies Meta<typeof Icon>

export default meta
type Story = StoryObj<typeof meta>

const NAMES = [
  "send",
  "receive",
  "scan",
  "qr-code",
  "question-circle",
  "wallet",
  "bank",
  "crypto-wallet",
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
  "copy-simple",
  "share",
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
  "home-3-line",
  "wallet-line",
  "add-large-line",
  "arrow-left-right-fill",
  "line-chart-line",
  "coins-line",
  "safe-line",
  "history-line",
  "contacts-book-line",
  "hearts-fill",
  "notification-2-line",
  "qr-code-line",
  "eye-line",
  "arrow-down-line",
  "arrow-right-up-line",
  "arrow-up-down-line",
  "arrow-left-down-line",
  "expand-right-line",
  "magnifying-glass",
  "arrow-down-s-line",
  "arrow-up-s-line",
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
