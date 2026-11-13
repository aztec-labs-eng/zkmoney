import type { Meta, StoryObj } from "@storybook/react-vite"
import { PromoCard, PromoCarousel } from "@obsidion/web-ds"

const chains = (colors: string[]) => (
  <span style={{ display: "flex" }}>
    {colors.map((color, i) => (
      <span
        key={color}
        style={{
          width: 32,
          height: 32,
          marginLeft: i ? -10 : 0,
          borderRadius: "50%",
          border: "3px solid rgba(255, 255, 255, 0.05)",
          background: color,
          boxSizing: "border-box",
        }}
      />
    ))}
  </span>
)

const cards = [
  <PromoCard
    key="gold"
    tone="gold"
    title="Pay anyone via link"
    body="Skip asking your friend for their address."
    onClick={() => {}}
  />,
  <PromoCard
    key="violet"
    tone="violet"
    title="Fund an app, card or exchange"
    art={chains(["#1c2b2a", "#3a2f7a", "#26262c", "#0052ff", "#5741d9"])}
    onClick={() => {}}
  />,
  <PromoCard
    key="green"
    tone="green"
    title="Withdraw to a fresh address"
    art={
      <>
        {chains(["#627eea", "#2d374b", "#ff0420", "#1c2b2a", "#14f195"])}
        <span>21 Networks</span>
      </>
    }
    onClick={() => {}}
  />,
]

const meta = {
  title: "Banners/PromoCarousel",
  component: PromoCarousel,
  args: { nextLabel: "Next", previousLabel: "Previous", ariaLabel: "Explore", children: cards },
  decorators: [(Story) => <div style={{ width: 820, maxWidth: "100%" }}>{Story()}</div>],
} satisfies Meta<typeof PromoCarousel>

export default meta
type Story = StoryObj<typeof meta>

export const Explore: Story = {}

export const Phone: Story = {
  decorators: [(Story) => <div style={{ width: 370 }}>{Story()}</div>],
}

export const Cards: Story = {
  render: () => <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>{cards}</div>,
}
