import type { Meta, StoryObj } from "@storybook/react-vite"
import { PromoArt, PromoCard, PromoCarousel } from "@obsidion/web-ds"

const cards = [
  <PromoCard
    key="split"
    title="Split a bill"
    body="One paylink per friend."
    art={<PromoArt name="link" />}
    onClick={() => {}}
  />,
  <PromoCard
    key="savings"
    title="Grow your savings"
    body="Earn up to 4.5% a year."
    art={<PromoArt name="chart" />}
    onClick={() => {}}
  />,
  <PromoCard
    key="receive"
    title="Receive"
    body="Share your QR code."
    art={<PromoArt name="qr" />}
    onClick={() => {}}
  />,
]

const meta = {
  title: "Banners/PromoCarousel",
  component: PromoCarousel,
  args: { ariaLabel: "Explore", children: cards },
  decorators: [(Story) => <div style={{ width: 820, maxWidth: "100%" }}>{Story()}</div>],
} satisfies Meta<typeof PromoCarousel>

export default meta
type Story = StoryObj<typeof meta>

export const Explore: Story = {}

/** A phone's column: one and a half cards. */
export const Phone: Story = {
  decorators: [(Story) => <div style={{ width: 370 }}>{Story()}</div>],
}
