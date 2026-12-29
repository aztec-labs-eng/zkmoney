import type { Meta, StoryObj } from "@storybook/react-native"
import { useState } from "react"
import { SegmentedControl } from "./SegmentedControl"

const AMOUNTS = ["None", "$1", "$5", "$10", "$15"].map((label) => ({ key: label, label }))

function Amounts({ count }: { count: number }) {
  const [picked, setPicked] = useState("$1")
  return (
    <SegmentedControl
      label="ETH for gas"
      items={AMOUNTS.slice(0, count)}
      value={picked}
      onChange={setPicked}
    />
  )
}

const meta = {
  title: "Payments/SegmentedControl",
  component: SegmentedControl,
  render: () => <Amounts count={5} />,
  args: { label: "ETH for gas", items: AMOUNTS, value: "$1", onChange: () => {} },
} satisfies Meta<typeof SegmentedControl>

export default meta
type Story = StoryObj<typeof meta>

export const FiveAmounts: Story = {}

export const TwoAmounts: Story = { render: () => <Amounts count={2} /> }
