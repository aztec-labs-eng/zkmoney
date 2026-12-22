import type { Meta, StoryObj } from "@storybook/react-vite"
import { PillButton, PickRow } from "@obsidion/web-ds"

const meta = {
  title: "Rows & Lists/PickRow",
  component: PickRow,
  args: { name: "Bo", value: "$31.00", onPick: () => {} },
} satisfies Meta<typeof PickRow>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {}

export const Checked: Story = { args: { checked: true } }

export const Done: Story = { args: { name: "Ada", value: "Paid", onPick: undefined } }

export const WithDetail: Story = {
  args: { name: "Joe", detail: "joe.zk.money", value: "Paid", onPick: undefined },
}

export const WithAction: Story = {
  args: {
    name: "$24.00",
    onPick: undefined,
    action: <PillButton label="Pay" tone="brand" onClick={() => {}} />,
  },
}
