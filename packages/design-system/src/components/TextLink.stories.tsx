import type { Meta, StoryObj } from "@storybook/react-vite"
import { TextLink } from "@obsidion/web-ds"

const meta = {
  title: "Navigation/TextLink",
  component: TextLink,
  args: { children: "View all contacts", onClick: () => {} },
} satisfies Meta<typeof TextLink>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {}

export const TrailingIcon: Story = { args: { children: "Scan QR code", trailingIcon: "qr-scan" } }

export const LeadingIcon: Story = {
  args: { children: "Savings", leadingIcon: "arrow-left" },
}

export const Small: Story = { args: { children: "Or connect a wallet to fund", size: 13 } }

export const External: Story = {
  args: { children: "Which passkey managers work?", href: "https://zk.money" },
}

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

export const Gradient: Story = {
  args: {
    children: "Split this amount with friends",
    size: 13,
    leadingIcon: "receipt",
    gradient: true,
  },
}

export const Disabled: Story = { args: { disabled: true } }
