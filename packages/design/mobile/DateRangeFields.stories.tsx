import type { Meta, StoryObj } from "@storybook/react-native"
import { DateRangeFields } from "./DateRangeFields"

const meta = {
  title: "Navigation/DateRangeFields",
  component: DateRangeFields,
  args: { fromLabel: "From", toLabel: "To", fromText: "", toText: "", active: "from" },
} satisfies Meta<typeof DateRangeFields>

export default meta
type Story = StoryObj<typeof meta>

export const Empty: Story = {}

export const Started: Story = { args: { fromText: "1 Nov 2026", active: "to" } }

export const Complete: Story = { args: { fromText: "1 Nov 2026", toText: "13 Nov 2026" } }
