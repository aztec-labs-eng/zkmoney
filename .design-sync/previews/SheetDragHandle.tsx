import { SheetDragHandle } from "@obsidion/web-ds"

const SheetTop = ({ opacity }: { opacity?: number }) => (
  <div
    style={{
      width: 320,
      background: "#212121",
      borderRadius: "24px 24px 0 0",
      padding: "8px 24px 24px",
      display: "flex",
      flexDirection: "column",
      alignItems: "center",
      gap: 20,
    }}
  >
    <SheetDragHandle opacity={opacity} />
    <span style={{ alignSelf: "flex-start", color: "#FDFDFD", fontSize: 18, fontWeight: 600 }}>Confirm send</span>
  </div>
)

export const OnSheet = () => <SheetTop />

export const Prominent = () => <SheetTop opacity={0.5} />
