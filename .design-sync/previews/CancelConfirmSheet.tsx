import { CancelConfirmSheet } from "@obsidion/web-ds"

const sheet = { background: "var(--surface-sheet)", borderRadius: 24 }

export const CancelSend = () => (
  <div style={{ width: 360 }}>
    <div style={sheet}>
      <CancelConfirmSheet flow="send" estimatedFee="$0.04" />
    </div>
  </div>
)

export const CancelWithdraw = () => (
  <div style={{ width: 360 }}>
    <div style={sheet}>
      <CancelConfirmSheet flow="withdraw" estimatedFee="$0.04" />
    </div>
  </div>
)

export const CancelPaylink = () => (
  <div style={{ width: 360 }}>
    <div style={sheet}>
      <CancelConfirmSheet flow="paylinkCreate" estimatedFee="$0.04" />
    </div>
  </div>
)
