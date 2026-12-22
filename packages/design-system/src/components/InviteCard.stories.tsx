import type { Meta, StoryObj } from "@storybook/react-vite"
import { InviteCard } from "@obsidion/web-ds"

const meta = {
  title: "Cards/InviteCard",
  component: InviteCard,
  args: {
    title: "Invite friends",
    body: "Share your link so they can join zk.money.",
    copyLabel: "Copy link",
    shareLabel: "Share",
    onCopy: () => {},
    onShare: () => {},
  },
  decorators: [(Story) => <div style={{ width: 244, maxWidth: "100%" }}>{Story()}</div>],
} satisfies Meta<typeof InviteCard>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {}

export const Copied: Story = { args: { copyLabel: "Copied!", copied: true } }

export const Phone: Story = {
  decorators: [(Story) => <div style={{ width: 370 }}>{Story()}</div>],
}

export const Row: Story = {
  args: { layout: "row", link: "invite.zk.money/b6fbr2d", copyLabel: "Copy invite link" },
  decorators: [(Story) => <div style={{ width: 820, maxWidth: "100%" }}>{Story()}</div>],
}

export const RowCopied: Story = {
  args: {
    layout: "row",
    link: "invite.zk.money/b6fbr2d",
    copyLabel: "Invite link copied",
    copied: true,
  },
}
