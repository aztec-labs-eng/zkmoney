import type { Meta, StoryObj } from "@storybook/react-vite"
import { PillButton, PickRow } from "@obsidion/web-ds"

const meta = {
  title: "Rows & Lists/PickRow",
  component: PickRow,
  args: { name: "Bo", value: "$31.00", onPick: () => {} },
} satisfies Meta<typeof PickRow>

export default meta
type Story = StoryObj<typeof meta>

/** A name on a split, not picked. */
export const Default: Story = {}

/** The picked name: indigo edge, avatar and radio. */
export const Checked: Story = { args: { checked: true } }

/** A share already paid: dimmed, no radio. */
export const Done: Story = { args: { name: "Ada", value: "Paid", onPick: undefined } }

/** The requester, by the name they go by over their zk.money name. */
export const WithDetail: Story = {
  args: { name: "Joe", detail: "joe.zk.money", value: "Paid", onPick: undefined },
}

/** An amount to take by its own button, as an open place on a split. */
export const WithAction: Story = {
  args: {
    name: "$24.00",
    onPick: undefined,
    action: <PillButton label="Pay" tone="brand" onClick={() => {}} />,
  },
}
