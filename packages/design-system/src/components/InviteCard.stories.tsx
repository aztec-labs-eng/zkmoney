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

export const Copied: Story = { args: { copyLabel: "Copied!" } }

export const Phone: Story = {
  decorators: [(Story) => <div style={{ width: 370 }}>{Story()}</div>],
}

/** The row with Share as a round glyph capsule, as Version D's Wallet. */
export const RowShareIcon: Story = {
  args: {
    layout: "row",
    link: "invite.zk.money/b6fbr2d",
    copyLabel: "Copy invite link",
    shareIconOnly: true,
  },
  decorators: [(Story) => <div style={{ width: 820, maxWidth: "100%" }}>{Story()}</div>],
}

/** The whole card as one button, as the phone's Invite friends that opens the sheet. */
export const Button: Story = {
  args: { layout: "button", onOpen: () => {} },
  decorators: [(Story) => <div style={{ width: 345 }}>{Story()}</div>],
}

/** What the phone's button opens. */
export const Sheet: Story = {
  args: {
    layout: "sheet",
    link: "invite.zk.money/b6fbr2d",
    copyLabel: "Copy invite link",
    onClose: () => {},
  },
  decorators: [(Story) => <div style={{ width: 370 }}>{Story()}</div>],
}

/** One line with the link in the copy capsule, as Wallet's Invite friends. */
export const Row: Story = {
  args: { layout: "row", link: "invite.zk.money/b6fbr2d", copyLabel: "Copy invite link" },
  decorators: [(Story) => <div style={{ width: 820, maxWidth: "100%" }}>{Story()}</div>],
}
