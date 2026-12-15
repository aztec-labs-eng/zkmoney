import type { Meta, StoryObj } from "@storybook/react-vite"
import { PromoArt } from "@obsidion/web-ds"

const meta = {
  title: "Banners/PromoArt",
  component: PromoArt,
  args: { name: "link" },
  decorators: [(Story) => <div style={{ width: 52, height: 54 }}>{Story()}</div>],
} satisfies Meta<typeof PromoArt>

export default meta
type Story = StoryObj<typeof meta>

export const Link: Story = {}
export const Chart: Story = { args: { name: "chart" } }
export const Qr: Story = { args: { name: "qr" } }
