import type { Meta, StoryObj } from "@storybook/react-vite"
import { TabBar } from "@obsidion/web-ds"

const tabs = [
  { name: "home", label: "Home", icon: "home" },
  { name: "payments", label: "Payments", icon: "payments-arrows" },
  { name: "activity", label: "Activity", icon: "history-clock" },
  { name: "profile", label: "Profile", icon: "person" },
]

const meta = {
  title: "Navigation/TabBar",
  component: TabBar,
  decorators: [(Story) => <div style={{ width: 360 }}>{Story()}</div>],
} satisfies Meta<typeof TabBar>

export default meta
type Story = StoryObj<typeof meta>

export const HomeActive: Story = {
  args: { tabs, activeTab: "home" },
}

export const ActivityActive: Story = {
  args: { tabs, activeTab: "activity" },
}
