import { Card, IconCircle, RowChevron } from "@obsidion/web-ds"

export const SettingsRow = () => (
  <Card style={{ width: 300 }}>
    <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
      <IconCircle name="lock-shield" />
      <span style={{ flex: 1, fontSize: 16, fontWeight: 500 }}>Security</span>
      <RowChevron />
    </div>
  </Card>
)

export const PlainRow = () => (
  <div style={{ display: "flex", alignItems: "center", gap: 12, width: 280 }}>
    <span style={{ flex: 1, fontSize: 14, color: "#BFC2D7" }}>View all activity</span>
    <RowChevron />
  </div>
)
