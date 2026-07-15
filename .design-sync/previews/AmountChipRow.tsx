import { AmountChipRow } from "@obsidion/web-ds"

export const Glass = () => (
  <div style={{ width: 360 }}>
    <AmountChipRow values={[10, 25, 50, 100]} />
  </div>
)

export const Flat = () => (
  <div style={{ width: 360 }}>
    <AmountChipRow values={[10, 25, 50, 100]} glass={false} />
  </div>
)
