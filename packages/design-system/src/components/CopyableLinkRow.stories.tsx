import type { Meta, StoryObj } from "@storybook/react-vite"
import { CopyableLinkRow } from "@zkmoney/design-system"

const meta = {
  title: "Rows & Lists/CopyableLinkRow",
  component: CopyableLinkRow,
} satisfies Meta<typeof CopyableLinkRow>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {
  args: {
    url: "https://wallet.staging.zk.money/request#abc123",
    onCopy: () => {},
  },
}

export const Copied: Story = {
  args: {
    url: "https://wallet.staging.zk.money/request#abc123",
    copied: true,
    onCopy: () => {},
  },
}
