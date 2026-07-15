import { PurpleBlueGradientBackground } from "@obsidion/web-ds"

export const Default = () => (
  <div style={{ position: "relative", width: 320, height: 260, overflow: "hidden", borderRadius: 16 }}>
    <PurpleBlueGradientBackground />
  </div>
)

export const WithContent = () => (
  <div style={{ position: "relative", width: 320, height: 260, overflow: "hidden", borderRadius: 16 }}>
    <PurpleBlueGradientBackground>
      <div style={{ padding: 24, color: "#FDFDFD", fontSize: 18, fontWeight: 600 }}>Welcome to zk.money</div>
    </PurpleBlueGradientBackground>
  </div>
)
