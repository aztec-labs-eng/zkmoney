import type { Meta, StoryObj } from "@storybook/react-native"
import { action } from "storybook/actions"
import { ChipRow } from "./Chip"
import { ExampleChip } from "./ExampleChip"

const meta = {
  title: "Buttons/ExampleChip",
  component: ExampleChip,
  args: {
    icon: "arrow-up-right-bold",
    label: "send 10 to @alex",
    accessibilityHint: "Types it into the search",
    onPress: action("press"),
  },
} satisfies Meta<typeof ExampleChip>

export default meta
type Story = StoryObj<typeof meta>

export const Command: Story = {}

export const Row: Story = {
  render: () => (
    <ChipRow>
      <ExampleChip icon="arrow-up-right-bold" label="send 10 to @alex" onPress={action("send")} />
      <ExampleChip
        icon="arrow-up-right-bold"
        label="withdraw 20 to Ledger"
        onPress={action("withdraw")}
      />
      <ExampleChip icon="search-field" label="last week" onPress={action("activity")} />
    </ChipRow>
  ),
}
