import type { Meta, StoryObj } from "@storybook/react-vite"
import { ContactAvatar, PillButton, PrivacyRating, SearchResultRow } from "@obsidion/web-ds"

const meta = {
  title: "Rows & Lists/SearchResultRow",
  component: SearchResultRow,
  decorators: [(Story) => <div style={{ width: 820, maxWidth: "100%" }}>{Story()}</div>],
} satisfies Meta<typeof SearchResultRow>

export default meta
type Story = StoryObj<typeof meta>

export const TagResult: Story = {
  args: { title: "@honktheg00se", subtitle: "zk.money", onClick: () => {} },
}

export const EmailResult: Story = {
  args: { title: "goose@gmail.com", subtitle: "Send via email paylink", onClick: () => {} },
}

const send = <PillButton label="Send" size="md" tone="brand" onClick={() => {}} />

/** New payment: a zk.money friend, with Request and Send. */
export const FriendCard: Story = {
  args: {
    variant: "card",
    title: "@alex",
    subtitle: "alex.zk.money · zk.money friend",
    leading: <ContactAvatar kind="friend" name="alex" />,
    rating: <PrivacyRating tones={["clear", "clear", "clear"]} label="High" />,
    actions: (
      <>
        <PillButton label="Request" size="md" onClick={() => {}} />
        {send}
      </>
    ),
  },
}

/** New payment: an address this wallet never used, with its first-time caution. */
export const NewAddressCard: Story = {
  args: {
    variant: "card",
    title: "0x91bC…3aF4",
    subtitle: "External wallet · New address",
    leading: <ContactAvatar kind="wallet" name="0x91bC" />,
    rating: <PrivacyRating tones={["clear", "weak", "clear"]} label="Medium" />,
    actions: send,
    note: "First time sending here. Check the address before you send.",
  },
}

/** New payment: a @tag nobody holds; a row with no actions or note. */
export const NotFoundCard: Story = {
  args: {
    variant: "card",
    title: "No one found with @nobody",
    subtitle: "Check the spelling. A @tag must match exactly.",
    leading: <ContactAvatar kind="wallet" name="?" />,
  },
}
