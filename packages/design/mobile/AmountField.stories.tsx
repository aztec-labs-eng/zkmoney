import type { Meta, StoryObj } from "@storybook/react-native"
import { useState } from "react"
import { AmountField, type AmountFieldProps } from "./AmountField"

function Live(props: Omit<AmountFieldProps, "value" | "onChangeText"> & { initial?: string }) {
  const [value, setValue] = useState(props.initial ?? "")
  return <AmountField {...props} value={value} onChangeText={setValue} />
}

const meta = {
  title: "Payments/AmountField",
  component: Live,
  args: {
    label: "Amount",
    note: "Available: $4,820.15",
    action: { label: "Max", onPress: () => {} },
  },
} satisfies Meta<typeof Live>

export default meta
type Story = StoryObj<typeof meta>

export const Empty: Story = {}

export const Typed: Story = { args: { initial: "25.00" } }

export const Error: Story = { args: { initial: "9000", error: "Not enough available" } }
