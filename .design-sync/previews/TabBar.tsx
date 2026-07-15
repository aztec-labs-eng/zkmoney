import { TabBar } from "@obsidion/web-ds"

const tabs = [
  { name: "home", label: "Home", icon: "home" },
  { name: "payments", label: "Payments", icon: "payments-arrows" },
  { name: "activity", label: "Activity", icon: "history-clock" },
  { name: "profile", label: "Profile", icon: "person" },
]

export const HomeActive = () => (
  <div style={{ width: 360 }}>
    <TabBar tabs={tabs} activeTab="home" />
  </div>
)

export const ActivityActive = () => (
  <div style={{ width: 360 }}>
    <TabBar tabs={tabs} activeTab="activity" />
  </div>
)
