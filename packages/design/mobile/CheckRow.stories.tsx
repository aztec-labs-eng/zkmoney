import type { Meta, StoryObj } from "@storybook/react-native"
import { useState } from "react"
import { CheckRow, type CheckRowProps } from "./CheckRow"
import { Text } from "./Text"

function Live({ checked: initial, ...props }: CheckRowProps) {
  const [checked, setChecked] = useState(initial)
  return <CheckRow {...props} checked={checked} onChange={setChecked} />
}

const link = (words: string) => (
  <Text tone="secondary" style={{ textDecorationLine: "underline" }} onPress={() => {}}>
    {words}
  </Text>
)

const meta = {
  title: "Payments/CheckRow",
  component: CheckRow,
  render: (args) => <Live {...args} />,
  args: {
    checked: false,
    onChange: () => {},
    label: "Accept the terms",
    children: (
      <>
        I've read and accept zk.money's {link("Terms of Use")}, and Sky's {link("Terms of Use")} and{" "}
        {link("User Risks")}.
      </>
    ),
  },
} satisfies Meta<typeof CheckRow>

export default meta
type Story = StoryObj<typeof meta>

export const Unticked: Story = {}

export const Ticked: Story = { args: { checked: true } }
