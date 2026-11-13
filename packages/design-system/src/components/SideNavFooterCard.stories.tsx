import type { Meta, StoryObj } from "@storybook/react-vite"
import { SideNavFooterCard } from "@obsidion/web-ds"

const meta = {
  title: "Navigation/SideNavFooterCard",
  component: SideNavFooterCard,
  decorators: [(Story) => <div style={{ width: 252 }}>{Story()}</div>],
} satisfies Meta<typeof SideNavFooterCard>

export default meta
type Story = StoryObj<typeof meta>

export const GiveFeedback: Story = {
  args: { icon: "hearts-fill", label: "Give feedback" },
}
