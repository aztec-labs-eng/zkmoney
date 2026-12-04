import type { Meta, StoryObj } from "@storybook/react-vite"
import { CardArt } from "@obsidion/web-ds"

const meta = {
  title: "Payments/CardArt (proposed)",
  component: CardArt,
  decorators: [(Story) => <div style={{ width: 362 }}>{Story()}</div>],
} satisfies Meta<typeof CardArt>

export default meta
type Story = StoryObj<typeof meta>

export const NoCardYet: Story = {
  args: {
    brand: "zk.money",
    number: "•••• •••• •••• ••••",
    footLeft: "VIRTUAL",
    footRight: "VISA",
  },
}

export const Issued: Story = {
  args: { brand: "zk.money", number: "•••• 4821", footLeft: "VIRTUAL", footRight: "VISA" },
}

export const Locked: Story = {
  args: { ...Issued.args, lockedLabel: "Locked" },
}
