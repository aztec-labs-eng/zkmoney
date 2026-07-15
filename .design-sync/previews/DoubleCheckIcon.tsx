import { DoubleCheckIcon } from "@obsidion/web-ds"

export const DeliveredTimestamp = () => (
  <div style={{ display: "flex", alignItems: "center", gap: 4, color: "#BFC2D7", fontSize: 12 }}>
    <span>11:15</span>
    <DoubleCheckIcon />
  </div>
)

export const SettledAmount = () => (
  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
    <span style={{ fontSize: 16, fontWeight: 600, color: "#56E79D" }}>+$25.23</span>
    <DoubleCheckIcon size={16} />
  </div>
)

export const Muted = () => (
  <div style={{ display: "flex", alignItems: "center", gap: 4, color: "#BFC2D7", fontSize: 12 }}>
    <span>Sent 09:41</span>
    <DoubleCheckIcon color="#BFC2D7" />
  </div>
)
