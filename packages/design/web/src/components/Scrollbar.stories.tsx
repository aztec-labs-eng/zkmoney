import type { Meta, StoryObj } from "@storybook/react-vite"

const meta = {
  title: "Foundations/Scrollbar",
} satisfies Meta

export default meta
type Story = StoryObj<typeof meta>

/** Any scroll container gets the bar: here a 240px box of 30 lines. */
export const ScrollingBox: Story = {
  render: () => (
    <div
      style={{
        width: 320,
        height: 240,
        overflowY: "auto",
        padding: 16,
        borderRadius: 16,
        background: "var(--surface-card)",
        color: "var(--text-primary)",
        fontFamily: "var(--font-body)",
      }}
    >
      {Array.from({ length: 30 }, (_, i) => (
        <p key={i} style={{ margin: "0 0 12px" }}>
          Line {i + 1}
        </p>
      ))}
    </div>
  ),
}
