import type { Meta, StoryObj } from "@storybook/react-vite"
import { SearchField, SearchFieldButton } from "@obsidion/web-ds"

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

/** A page's search: the large capsule with Paste while it is empty. */
export const Large: Story = {
  decorators: [(Story) => <div style={{ width: 640 }}>{Story()}</div>],
  args: {
    "size": "lg",
    "placeholder": "Search a @tag or paste an address",
    "aria-label": "Search a @tag or paste an address",
    "trailing": <SearchFieldButton label="Paste" icon="clipboard" onClick={() => {}} />,
  },
}

/** Once it holds text, the close circle clears it. */
export const LargeFilled: Story = {
  decorators: [(Story) => <div style={{ width: 640 }}>{Story()}</div>],
  args: {
    "size": "lg",
    "defaultValue": "0xc586a1F3c4d2e9b8A7f6E5d4c3B2a19be827da",
    "aria-label": "Search a @tag or paste an address",
    "trailing": <SearchFieldButton label="Clear" icon="close-line" iconOnly onClick={() => {}} />,
  },
}
