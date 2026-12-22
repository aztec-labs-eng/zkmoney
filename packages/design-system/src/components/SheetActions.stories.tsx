import type { Meta, StoryObj } from "@storybook/react-vite"
import type { CSSProperties } from "react"
import { PrimaryGradientButton, SheetActions } from "@obsidion/web-ds"

const meta = {
  title: "Sheets & Modals/SheetActions",
  component: SheetActions,
} satisfies Meta<typeof SheetActions>

export default meta
type Story = StoryObj<typeof meta>

const card: CSSProperties = {
  boxSizing: "border-box",
  display: "flex",
  flexDirection: "column",
  gap: 24,
  width: 420,
  maxHeight: 360,
  overflowY: "auto",
  padding: 40,
  borderRadius: 24,
  background: "var(--surface-sheet)",
  color: "var(--text-secondary)",
}

const noop = () => {}

export const PinnedInAScrollingCard: Story = {
  args: { children: null },
  render: () => (
    <div style={card}>
      {Array.from({ length: 8 }, (_, i) => (
        <p key={i} style={{ margin: 0 }}>
          Line {i + 1} of a body taller than the card.
        </p>
      ))}
      <p style={{ margin: 0 }}>The last line scrolls fully into view above the action.</p>
      <SheetActions>
        <PrimaryGradientButton title="Got it" onClick={noop} />
      </SheetActions>
    </div>
  ),
}
