import { useState } from "react"
import type { Meta, StoryObj } from "@storybook/react-vite"
import { SegmentedControl } from "@obsidion/web-ds"

const meta = {
  title: "Navigation/SegmentedControl",
  component: SegmentedControl,
} satisfies Meta<typeof SegmentedControl>

export default meta
type Story = StoryObj<typeof meta>

const options = [
  { value: "received", label: "Received" },
  { value: "sent", label: "Sent" },
]

export const ReceivedSent: Story = {
  args: { options, value: "received", onChange: () => {}, ariaLabel: "Requests" },
  render: (args) => {
    const [value, setValue] = useState(args.value)
    return <SegmentedControl {...args} value={value} onChange={setValue} />
  },
}

/** The Appearance setting: icons, and the selected segment on the brand gradient. */
export const Appearance: Story = {
  args: {
    options: [
      { value: "light", label: "Light", icon: "sun-line" },
      { value: "dark", label: "Dark", icon: "moon-fill" },
    ],
    value: "dark",
    onChange: () => {},
    ariaLabel: "Appearance",
    variant: "brand",
  },
  render: (args) => {
    const [value, setValue] = useState(args.value)
    return <SegmentedControl {...args} value={value} onChange={setValue} />
  },
}

/** New request's "Who from?": spans the column, each segment an equal share. */
export const WhoFrom: Story = {
  args: {
    options: [
      { value: "contact", label: "A contact", icon: "contacts-line" },
      { value: "anyone", label: "Anyone", icon: "link" },
    ],
    value: "anyone",
    onChange: () => {},
    ariaLabel: "Who from",
    variant: "brand",
    fill: true,
  },
  decorators: [(Story) => <div style={{ width: 480 }}>{Story()}</div>],
  render: (args) => {
    const [value, setValue] = useState(args.value)
    return <SegmentedControl {...args} value={value} onChange={setValue} />
  },
}
