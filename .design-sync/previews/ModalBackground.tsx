import { ModalBackground } from "@obsidion/web-ds"

export const Default = () => (
  <div style={{ position: "relative", width: 320, height: 260, overflow: "hidden", borderRadius: 16 }}>
    <ModalBackground />
  </div>
)

export const WithContent = () => (
  <div style={{ position: "relative", width: 320, height: 260, overflow: "hidden", borderRadius: 16 }}>
    <ModalBackground>
      <div style={{ padding: 24, color: "#FDFDFD", fontSize: 18, fontWeight: 600 }}>New payment</div>
    </ModalBackground>
  </div>
)
