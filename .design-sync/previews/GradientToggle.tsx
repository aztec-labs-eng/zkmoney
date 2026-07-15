import { GradientToggle } from "@obsidion/web-ds"

export const On = () => <GradientToggle isOn />

export const Off = () => <GradientToggle isOn={false} />

export const InSettingsRow = () => (
  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", width: 300 }}>
    <span style={{ fontSize: 16, fontWeight: 500 }}>Face ID</span>
    <GradientToggle isOn />
  </div>
)
