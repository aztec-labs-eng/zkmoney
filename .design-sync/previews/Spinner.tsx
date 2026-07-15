import { Spinner } from "@obsidion/web-ds"

export const PendingRow = () => (
  <div style={{ display: "flex", alignItems: "center", gap: 6, color: "#BFC2D7", fontSize: 12 }}>
    <Spinner size={12} />
    <span>Pending</span>
  </div>
)

export const Proving = () => (
  <div style={{ display: "flex", alignItems: "center", gap: 10, color: "#FDFDFD", fontSize: 14 }}>
    <Spinner size={20} color="#A000FF" />
    <span>Keeping it private…</span>
  </div>
)

export const BalanceRefresh = () => (
  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
    <span style={{ fontSize: 24, fontWeight: 600, color: "#FDFDFD" }}>$1,284.09</span>
    <Spinner />
  </div>
)
