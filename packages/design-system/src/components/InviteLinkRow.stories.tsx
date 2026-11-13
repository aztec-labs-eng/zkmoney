import type { Meta, StoryObj } from "@storybook/react-vite"
import { InviteLinkRow } from "@obsidion/web-ds"

const meta = {
  title: "Rows & Lists/InviteLinkRow",
  component: InviteLinkRow,
  args: {
    title: "Invite friends",
    body: "Share your link so they can join zk.money.",
    link: "invite.zk.money/b6fbr2d",
    pendingLabel: "Creating your link…",
    copyLabel: "Copy invite link",
    copied: false,
    onCopy: () => {},
    shareLabel: "Share",
    onShare: () => {},
  },
  render: (args) => (
    <div style={{ width: 820, maxWidth: "100%" }}>
      <InviteLinkRow {...args} />
    </div>
  ),
} satisfies Meta<typeof InviteLinkRow>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {}

export const Copied: Story = { args: { copied: true } }

/** Before the account service returns the code. */
export const Pending: Story = { args: { link: undefined } }
