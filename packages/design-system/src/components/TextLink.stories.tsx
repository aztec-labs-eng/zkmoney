import type { Meta, StoryObj } from "@storybook/react-vite"
import { TextLink } from "@obsidion/web-ds"

const meta = {
  title: "Navigation/TextLink",
  component: TextLink,
  args: { children: "View all contacts", onClick: () => {} },
} satisfies Meta<typeof TextLink>

export default meta
type Story = StoryObj<typeof meta>

/** Under a list, as "View all contacts" on Send. */
export const Default: Story = {}

/** With the scan mark after it, as Scan QR code on New request. */
export const TrailingIcon: Story = { args: { children: "Scan QR code", trailingIcon: "qr-scan" } }

/** With a chevron before it, as the way back to Savings. */
export const LeadingIcon: Story = {
  args: { children: "Savings", leadingIcon: "chevron-left" },
}

/** A smaller note under a card, as "Or connect a wallet to fund". */
export const Small: Story = { args: { children: "Or connect a wallet to fund", size: 13 } }

/** An external page, opened in a new tab. */
export const External: Story = {
  args: { children: "Which passkey managers work?", href: "https://zk.money" },
}

/** Inside a sentence, at the sentence's size. */
export const Inline: Story = {
  render: () => (
    <p style={{ fontSize: 13, color: "var(--text-secondary)" }}>
      Already have an account?{" "}
      <TextLink inline onClick={() => {}}>
        Log in
      </TextLink>
    </p>
  ),
}

/** New request's and Split a bill's actions: the link gradient. */
export const Gradient: Story = {
  args: {
    children: "Split this amount with friends",
    size: 13,
    leadingIcon: "receipt",
    gradient: true,
  },
}

export const Disabled: Story = { args: { disabled: true } }
