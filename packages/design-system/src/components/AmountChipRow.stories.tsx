import type { Meta, StoryObj } from "@storybook/react-vite"
import { AmountChipRow } from "@obsidion/web-ds"

const meta = {
  title: "Payments/AmountChipRow",
  component: AmountChipRow,
  decorators: [(Story) => <div style={{ width: 360 }}>{Story()}</div>],
} satisfies Meta<typeof AmountChipRow>

export default meta
type Story = StoryObj<typeof meta>

export const Glass: Story = {
  args: { values: [10, 25, 50, 100] },
}

export const Flat: Story = {
  args: { values: [10, 25, 50, 100], glass: false },
}
