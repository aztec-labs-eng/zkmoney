import type { Meta, StoryObj } from "@storybook/react-vite"
import { PrivatePaymentCard } from "@obsidion/web-ds"

const meta = {
  title: "Payments/PrivatePaymentCard",
  component: PrivatePaymentCard,
  decorators: [(Story) => <div style={{ width: 370 }}>{Story()}</div>],
} satisfies Meta<typeof PrivatePaymentCard>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {
  args: {
    fromLabel: "From",
    toLabel: "To",
    caption: "Private payment · Today",
    note: "Only you and the recipient can see this",
  },
}

export const Wide: Story = {
  args: Default.args,
  decorators: [(Story) => <div style={{ width: 480 }}>{Story()}</div>],
}
