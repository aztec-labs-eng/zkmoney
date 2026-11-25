import type { Meta, StoryObj } from "@storybook/react-vite"
import { FeatureCard, FeatureCardRow } from "@obsidion/web-ds"

const chains = (
  <span style={{ display: "flex" }}>
    {["#1c2b2a", "#3a2f7a", "#26262c", "#0052ff", "#5741d9"].map((color, i) => (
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

const meta = {
  title: "Banners/FeatureCard",
  component: FeatureCard,
  decorators: [(Story) => <div style={{ width: 820, maxWidth: "100%" }}>{Story()}</div>],
} satisfies Meta<typeof FeatureCard>

export default meta
type Story = StoryObj<typeof meta>

/** Payments' two lead cards. */
export const Payments: Story = {
  args: { title: "" },
  render: () => (
    <FeatureCardRow>
      <FeatureCard
        title="Send to an app, card or wallet"
        body="ether.fi, Hyperliquid and more."
        art={chains}
        onClick={() => {}}
      />
      <FeatureCard
        title="Pay anyone via link"
        body="Skip asking an address."
        action={{ label: "Create link", onClick: () => {} }}
      />
    </FeatureCardRow>
  ),
}

export const Phone: Story = {
  ...Payments,
  decorators: [(Story) => <div style={{ width: 370 }}>{Story()}</div>],
}

/** Settings' two lead cards: a brand tile, a gradient title and a chevron, in one row. */
export const WithIcon: Story = {
  args: { title: "" },
  render: () => (
    <FeatureCardRow>
      <FeatureCard
        icon="hearts-fill"
        title="Help us improve zk.money"
        body="How do you find the wallet?"
        onClick={() => {}}
      />
      <FeatureCard
        icon="bug"
        title="Report a bug"
        body="Have you experienced an issue?"
        onClick={() => {}}
      />
    </FeatureCardRow>
  ),
}
