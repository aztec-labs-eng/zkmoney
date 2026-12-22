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
  args: { "placeholder": "Search networks", "aria-label": "Search networks" },
}

export const Navigation: Story = {
  args: {
    "size": "sm",
    "placeholder": "Search tag",
    "aria-label": "Search tag",
    "suffix": ".zk.money",
  },
}

export const Large: Story = {
  decorators: [(Story) => <div style={{ width: 640 }}>{Story()}</div>],
  args: {
    "size": "lg",
    "placeholder": "Search a @tag or paste an address",
    "aria-label": "Search a @tag or paste an address",
    "trailing": <SearchFieldButton label="Paste" icon="clipboard" onClick={() => {}} />,
  },
}

export const LargeFilled: Story = {
  decorators: [(Story) => <div style={{ width: 640 }}>{Story()}</div>],
  args: {
    "size": "lg",
    "defaultValue": "0xc586a1F3c4d2e9b8A7f6E5d4c3B2a19be827da",
    "aria-label": "Search a @tag or paste an address",
    "trailing": <SearchFieldButton label="Clear" icon="x" iconOnly onClick={() => {}} />,
  },
}
