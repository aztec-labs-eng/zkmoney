import { useState } from "react"
import type { Meta, StoryObj } from "@storybook/react-vite"
import { StepperField } from "@obsidion/web-ds"

const meta = {
  title: "Forms/StepperField",
  component: StepperField,
  args: {
    label: "Start with",
    value: "$1,000",
    onChange: () => {},
    onDecrement: () => {},
    onIncrement: () => {},
    decrementLabel: "Less",
    incrementLabel: "More",
  },
  decorators: [(Story) => <div style={{ width: 320, maxWidth: "100%" }}>{Story()}</div>],
} satisfies Meta<typeof StepperField>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {}

/** At zero the minus button is disabled. */
export const AtMinimum: Story = { args: { label: "Add every month", value: "$0", atMinimum: true } }

export const Live: Story = {
  render: (args) => {
    const [value, setValue] = useState(100)
    return (
      <StepperField
        {...args}
        label="Add every month"
        value={`$${value.toLocaleString("en-US")}`}
        onChange={(text) => setValue(Number(text.replace(/[^\d]/g, "")) || 0)}
        onDecrement={() => setValue((v) => Math.max(0, v - 10))}
        onIncrement={() => setValue((v) => v + 10)}
        atMinimum={value === 0}
      />
    )
  },
}
