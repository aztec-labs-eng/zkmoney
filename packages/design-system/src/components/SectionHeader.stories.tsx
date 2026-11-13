import type { Meta, StoryObj } from "@storybook/react-vite"
import { SectionHeader } from "@obsidion/web-ds"

const meta = {
  title: "Rows & Lists/SectionHeader",
  component: SectionHeader,
  decorators: [(Story) => <div style={{ width: 820, maxWidth: "100%" }}>{Story()}</div>],
} satisfies Meta<typeof SectionHeader>

export default meta
type Story = StoryObj<typeof meta>

export const Plain: Story = { args: { title: "Accounts" } }

/** A group label over a list, as Contacts' "zk.money friends". */
export const Muted: Story = { args: { title: "zk.money friends", tone: "muted" } }

export const WithViewAll: Story = {
  args: { title: "Transactions", action: { label: "View all", onClick: () => {} } },
}
