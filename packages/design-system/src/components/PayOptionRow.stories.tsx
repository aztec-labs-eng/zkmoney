import type { Meta, StoryObj } from "@storybook/react-vite"
import { Icon, PayOptionRow, Spinner } from "@obsidion/web-ds"

const meta = {
  title: "Rows & Lists/PayOptionRow",
  component: PayOptionRow,
  args: {
    icon: <Icon name="wallet" size={20} color="var(--text-primary)" />,
    title: "Crypto wallet",
    subtitle: "From any wallet on Ethereum",
    onClick: () => {},
  },
} satisfies Meta<typeof PayOptionRow>

export default meta
type Story = StoryObj<typeof meta>

export const Default: Story = {}

/** The option to take first: an indigo edge and its badge. */
export const Recommended: Story = { args: { recommended: true, badge: "Recommended" } }

/** Getting ready: a spinner in place of the chevron. */
export const Preparing: Story = {
  args: {
    subtitle: "Preparing a payment address…",
    trailing: <Spinner size={16} />,
    disabled: true,
  },
}
