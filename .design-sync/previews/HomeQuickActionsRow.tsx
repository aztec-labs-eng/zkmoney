import { HomeQuickActionsRow } from "@obsidion/web-ds"

export const FourActions = () => (
  <HomeQuickActionsRow
    actions={[
      { title: "Send", icon: "send" },
      { title: "Scan", icon: "scan" },
      { title: "Add funds", icon: "arrow-down-circle" },
      { title: "Withdraw", icon: "arrow-up-circle" },
    ]}
  />
)

export const ThreeActions = () => (
  <HomeQuickActionsRow
    actions={[
      { title: "Send", icon: "send" },
      { title: "Request", icon: "receive" },
      { title: "Scan", icon: "qr-code" },
    ]}
  />
)
