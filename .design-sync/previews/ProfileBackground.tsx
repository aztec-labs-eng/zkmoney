import { ProfileBackground } from "@obsidion/web-ds"

export const Default = () => (
  <div style={{ position: "relative", width: 320, height: 260, overflow: "hidden", borderRadius: 16 }}>
    <ProfileBackground />
  </div>
)

export const WithContent = () => (
  <div style={{ position: "relative", width: 320, height: 260, overflow: "hidden", borderRadius: 16 }}>
    <ProfileBackground>
      <div style={{ padding: 24 }}>
        <div style={{ fontSize: 20, fontWeight: 600, color: "#FDFDFD" }}>Profile</div>
        <div style={{ fontSize: 12, color: "#BFC2D7", marginTop: 4 }}>@cyphergirl · zk.money</div>
      </div>
    </ProfileBackground>
  </div>
)
