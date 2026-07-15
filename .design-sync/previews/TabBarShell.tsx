import { TabBarShell } from "@obsidion/web-ds"

const tabs = [
  { name: "home", label: "Home", icon: "home" },
  { name: "payments", label: "Payments", icon: "payments-arrows" },
  { name: "activity", label: "Activity", icon: "history-clock" },
  { name: "profile", label: "Profile", icon: "person" },
]

export const HomeActive = () => (
  <div style={{ width: 390 }}>
    <TabBarShell tabs={tabs} activeTab="home" />
  </div>
)

export const ProfileActive = () => (
  <div style={{ width: 390 }}>
    <TabBarShell tabs={tabs} activeTab="profile" />
  </div>
)
