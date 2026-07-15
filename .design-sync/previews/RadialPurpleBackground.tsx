import { RadialPurpleBackground } from "@obsidion/web-ds"

export const TopAnchor = () => (
  <div style={{ position: "relative", width: 320, height: 260, overflow: "hidden", borderRadius: 16 }}>
    <RadialPurpleBackground>
      <div style={{ padding: 24, textAlign: "center", color: "#FDFDFD", fontSize: 18, fontWeight: 600 }}>
        Claim your @tag
      </div>
    </RadialPurpleBackground>
  </div>
)

export const BottomAnchor = () => (
  <div style={{ position: "relative", width: 320, height: 260, overflow: "hidden", borderRadius: 16 }}>
    <RadialPurpleBackground anchor="bottom" />
  </div>
)
