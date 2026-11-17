import type { Meta, StoryObj } from "@storybook/react-native"
import { useState } from "react"
import { Field, type FieldProps } from "./Field"
import { Pill } from "./Pill"
import { Text } from "./Text"
import { TextButton } from "./TextButton"

function Live(props: Omit<FieldProps, "value" | "onChangeText"> & { initial?: string }) {
  const [value, setValue] = useState(props.initial ?? "")
  return <Field {...props} value={value} onChangeText={setValue} />
}

const meta = {
  title: "Payments/Field",
  component: Live,
  args: { label: "Add note (optional)", placeholder: "e.g. dinner" },
} satisfies Meta<typeof Live>

export default meta
type Story = StoryObj<typeof meta>

export const Note: Story = {}

export const Amount: Story = {
  args: {
    label: "Amount",
    placeholder: "$0.00",
    keyboardType: "decimal-pad",
    aside: (
      <Text variant="caption" tone="secondary">
        Available: <Text variant="captionBold">$25.75</Text>
      </Text>
    ),
    trailing: <TextButton label="MAX" onPress={() => {}} />,
  },
}

export const Error: Story = {
  args: { label: "Amount", initial: "1.234", error: "Use up to 2 decimal places" },
}

export const Large: Story = {
  args: {
    label: "Amount",
    large: true,
    leading: "$",
    placeholder: "0.00",
    trailing: <Pill label="USD" />,
  },
}
