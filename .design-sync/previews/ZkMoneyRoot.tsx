import { ZkMoneyRoot } from "@obsidion/web-ds"

export const Canvas = () => (
  <ZkMoneyRoot flush={false} style={{ width: 320 }}>
    <div style={{ fontSize: 16, fontWeight: 600 }}>Your balance is private</div>
    <div style={{ fontSize: 12, color: "#BFC2D7", marginTop: 4 }}>Only you can see your zk.money activity.</div>
  </ZkMoneyRoot>
)
