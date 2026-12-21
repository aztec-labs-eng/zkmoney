import type { Meta, StoryObj } from "@storybook/react-vite"
import { AccountPill, GradientInitialAvatar } from "@obsidion/web-ds"

const meta = {
  title: "Navigation/AccountPill",
  component: AccountPill,
} satisfies Meta<typeof AccountPill>

export default meta
type Story = StoryObj<typeof meta>

const base = {
  name: "brave-otter-42",
  domain: ".zk.money",
  avatar: <GradientInitialAvatar name="brave-otter-42" size={32} />,
  ariaLabel: "Account",
}

export const Default: Story = { args: base }

/** Opens an account menu. */
export const WithChevron: Story = { args: { ...base, chevron: true } }

/** The desktop top bar's pill: no avatar, the tag on one line, opening the account menu. */
export const Plain: Story = {
  args: {
    name: "honktheg00se",
    domain: ".zk.money",
    chevron: true,
    ariaLabel: "Account menu",
    menu: { expanded: false, controls: "account-menu" },
  },
}
