import type { Meta, StoryObj } from "@storybook/react-vite"
import { TokenChip } from "@obsidion/web-ds"

const dot = (color: string, size: number) => (
  <span
    style={{ display: "block", width: size, height: size, borderRadius: "50%", background: color }}
  />
)

const meta = {
  title: "Status & Feedback/TokenChip",
  component: TokenChip,
  args: {
    icon: dot("#f5ac37", 20),
    badge: dot("#627eea", 10),
    label: "DAI on Ethereum",
  },
} satisfies Meta<typeof TokenChip>

export default meta
type Story = StoryObj<typeof meta>

/** Over a step: names the token and network the step works on. */
export const Default: Story = {}

/** Opens the network and token picker. */
export const Button: Story = {
  args: { onClick: () => {}, ariaLabel: "Change network or token", ariaHasPopup: "dialog" },
}
