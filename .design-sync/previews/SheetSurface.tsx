import { SheetSurface } from "@obsidion/web-ds"

const body = { padding: "32px 24px 24px", display: "flex", flexDirection: "column" as const, gap: 8 }
const title = { fontFamily: "var(--font-display)", fontSize: 20, fontWeight: 600, color: "#fff" }
const line = { fontFamily: "var(--font-body)", fontSize: 14, color: "var(--text-secondary)" }

export const FloatingCard = () => (
  <div style={{ width: 360 }}>
    <SheetSurface corners="all">
      <div style={body}>
        <span style={title}>Payment received</span>
        <span style={line}>@cyphergirl sent you $25.00.</span>
        <span style={line}>Funds are already private and spendable.</span>
      </div>
    </SheetSurface>
  </div>
)

export const BottomDocked = () => (
  <div style={{ width: 360 }}>
    <SheetSurface corners="top">
      <div style={body}>
        <span style={title}>Withdraw to Ethereum</span>
        <span style={line}>Withdrawals exit through a one-time stealth address.</span>
        <span style={line}>Finalization on L1 usually takes a few minutes.</span>
      </div>
    </SheetSurface>
  </div>
)
