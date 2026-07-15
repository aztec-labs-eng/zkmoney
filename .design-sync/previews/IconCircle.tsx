import { IconCircle } from "@obsidion/web-ds"

export const Default = () => <IconCircle name="wallet" />

export const SettingsRowIcons = () => (
  <div style={{ display: "flex", gap: 12 }}>
    <IconCircle name="person-circle" />
    <IconCircle name="lock-shield" />
    <IconCircle name="bell" />
  </div>
)

export const Large = () => <IconCircle name="qr-code" size={56} glyphSize={22} />
