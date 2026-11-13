import { useState } from "react"
import type { Meta, StoryObj } from "@storybook/react-vite"
import { DateRangeFields } from "@obsidion/web-ds"
import type { DateRangeEnd } from "@obsidion/web-ds"

const meta = {
  title: "Navigation/DateRangeFields",
  component: DateRangeFields,
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 298 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof DateRangeFields>

export default meta
type Story = StoryObj<typeof meta>

const args = {
  fromLabel: "From",
  toLabel: "To",
  fromText: "1 Nov 2026",
  toText: "13 Nov 2026",
  active: "to" as DateRangeEnd,
}

export const CustomRange: Story = {
  args,
  render: (args) => {
    const [active, setActive] = useState(args.active)
    return <DateRangeFields {...args} active={active} onActivate={setActive} />
  },
}

export const OpenEnd: Story = {
  args: { ...args, toText: "" },
}
