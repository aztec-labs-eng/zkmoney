import { ConfirmationSheetDetailRow } from "@obsidion/web-ds"

export const FeeBreakdown = () => (
  <div style={{ width: 360 }}>
    <ConfirmationSheetDetailRow label="Fee" value="$0.02" />
    <ConfirmationSheetDetailRow label="Total" value="$25.02" />
    <ConfirmationSheetDetailRow label="Time" value="~30s" />
  </div>
)

export const NetworkRow = () => (
  <div style={{ width: 360 }}>
    <ConfirmationSheetDetailRow label="Network" value="Aztec mainnet" />
  </div>
)

export const LongValue = () => (
  <div style={{ width: 360 }}>
    <ConfirmationSheetDetailRow label="Recipient" value="0x84f3c1b29a77e04d5fbb61a2c83fd09c21aa40be" />
  </div>
)
