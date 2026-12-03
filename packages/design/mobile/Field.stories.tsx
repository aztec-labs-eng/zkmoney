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
  args: { label: "Note (optional)", placeholder: "For example, dinner on Friday" },
} satisfies Meta<typeof Live>

export default meta
type Story = StoryObj<typeof meta>

export const Note: Story = {}

export const Amount: Story = {
  args: {
    label: "Amount (optional)",
    leading: "$",
    placeholder: "0.00",
    keyboardType: "decimal-pad",
    trailing: <Pill label="USD" />,
  },
}

export const Error: Story = {
  args: { label: "Amount", initial: "1.234", error: "Use up to 2 decimal places" },
}

export const Pill_: Story = {
  name: "Pill",
  args: { label: "Add a note (optional)", placeholder: "Add a note (optional)", pill: true },
}

export const Aside: Story = {
  args: {
    label: "Amount",
    aside: (
      <Text variant="caption" tone="secondary">
        Available: <Text variant="captionBold">$25.75</Text>
      </Text>
    ),
    trailing: <TextButton label="Max" onPress={() => {}} />,
  },
}
