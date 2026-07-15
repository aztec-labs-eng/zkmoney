import { Card, Shimmer } from "@obsidion/web-ds"

const BalanceCard = () => (
  <Card style={{ width: 280 }} padding={16}>
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      <span style={{ fontSize: 12, color: "#BFC2D7" }}>Total balance</span>
      <span style={{ fontSize: 28, fontWeight: 600, color: "#FDFDFD" }}>$1,284.09</span>
      <span style={{ fontSize: 12, color: "#BFC2D7" }}>@cyphergirl · zk.money</span>
    </div>
  </Card>
)

export const Loading = () => (
  <Shimmer>
    <BalanceCard />
  </Shimmer>
)

export const Loaded = () => (
  <Shimmer active={false}>
    <BalanceCard />
  </Shimmer>
)
