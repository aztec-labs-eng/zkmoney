import type { Meta, StoryObj } from "@storybook/react-vite"
import { Numpad } from "@obsidion/web-ds"

const meta = {
  title: "Payments/Numpad",
  component: Numpad,
  decorators: [(Story) => <div style={{ width: 320 }}>{Story()}</div>],
} satisfies Meta<typeof Numpad>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {
  args: { value: "0" },
}
