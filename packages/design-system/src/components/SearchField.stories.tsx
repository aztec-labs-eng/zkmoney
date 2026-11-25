import type { Meta, StoryObj } from "@storybook/react-vite"
import { SearchField } from "@obsidion/web-ds"

const meta = {
  title: "Navigation/SearchField",
  component: SearchField,
  decorators: [(Story) => <div style={{ width: 252 }}>{Story()}</div>],
} satisfies Meta<typeof SearchField>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {
  args: { "placeholder": "Search", "aria-label": "Search" },
}

/** A tag search: the domain trails the input. */
export const WithSuffix: Story = {
  args: { "placeholder": "Search tag", "aria-label": "Search tag", "suffix": ".zk.money" },
}
