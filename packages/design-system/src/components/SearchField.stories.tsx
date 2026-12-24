import type { Meta, StoryObj } from "@storybook/react-vite"
import { SearchField, SearchFieldButton } from "@obsidion/web-ds"

const meta = {
  title: "Navigation/SearchField",
  component: SearchField,
  decorators: [(Story) => <div style={{ width: 252 }}>{Story()}</div>],
} satisfies Meta<typeof SearchField>

export default meta
type Story = StoryObj<typeof meta>

/** The input over a list, as the network and token picker's. */
export const Default: Story = {
  args: { "placeholder": "Search networks", "aria-label": "Search networks" },
}

/** The navigation's tag search: the 44px field, the domain trailing the input. */
export const Navigation: Story = {
  args: {
    "size": "sm",
    "placeholder": "Search tag",
    "aria-label": "Search tag",
    "suffix": ".zk.money",
  },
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
    "trailing": <SearchFieldButton label="Clear" icon="x" iconOnly onClick={() => {}} />,
  },
}
