import type { Meta, StoryObj } from "@storybook/react-vite"
import { TabBarShell } from "@obsidion/web-ds"

const tabs = [
  { name: "home", label: "Home", icon: "home" },
  { name: "payments", label: "Payments", icon: "payments-arrows" },
  { name: "activity", label: "Activity", icon: "history-clock" },
  { name: "profile", label: "Profile", icon: "person" },
]

const meta = {
  title: "Navigation/TabBarShell",
  component: TabBarShell,
  decorators: [(Story) => <div style={{ width: 390 }}>{Story()}</div>],
} satisfies Meta<typeof TabBarShell>

export default meta
type Story = StoryObj<typeof meta>

export const HomeActive: Story = {
  args: { tabs, activeTab: "home" },
}

export const ProfileActive: Story = {
  args: { tabs, activeTab: "profile" },
}
