import type { Meta, StoryObj } from "@storybook/react-vite"
import { GradientToggle } from "@obsidion/web-ds"

const meta = {
  title: "Buttons/GradientToggle",
  component: GradientToggle,
} satisfies Meta<typeof GradientToggle>

export default meta
type Story = StoryObj<typeof meta>

export const On: Story = {
  args: { isOn: true },
}

export const Off: Story = {
  args: { isOn: false },
}

export const InSettingsRow: Story = {
  args: { isOn: true },
  render: (args) => (
    <div
      style={{ display: "flex", alignItems: "center", justifyContent: "space-between", width: 300 }}
    >
      <span style={{ fontSize: 16, fontWeight: 500 }}>Face ID</span>
      <GradientToggle {...args} />
    </div>
  ),
}
