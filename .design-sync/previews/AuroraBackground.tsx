import { AuroraBackground } from "@obsidion/web-ds"

export const HomeCanvas = () => (
  <div style={{ position: "relative", width: 320, height: 260, overflow: "hidden", borderRadius: 16 }}>
    <AuroraBackground />
  </div>
)

export const WithContent = () => (
  <div style={{ position: "relative", width: 320, height: 260, overflow: "hidden", borderRadius: 16 }}>
    <AuroraBackground>
      <div style={{ padding: 24 }}>
        <div style={{ fontSize: 12, color: "#BFC2D7" }}>Total balance</div>
        <div style={{ fontSize: 32, fontWeight: 600, color: "#FDFDFD" }}>$1,284.09</div>
      </div>
    </AuroraBackground>
  </div>
)
