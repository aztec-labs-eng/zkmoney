import { GlassRowCard, RowChevron, SettingsRow } from "@obsidion/web-ds"

export const AccountGroup = () => (
  <GlassRowCard>
    <SettingsRow icon="person" label="Account" onClick={() => {}} trailing={<RowChevron />} />
    <SettingsRow icon="lock" label="Security" onClick={() => {}} trailing={<RowChevron />} />
    <SettingsRow icon="bell" label="Notifications" onClick={() => {}} trailing={<RowChevron />} />
  </GlassRowCard>
)

export const ValueRow = () => (
  <SettingsRow
    icon="wallet"
    label="Network"
    trailing={<span style={{ color: "var(--text-secondary)", fontSize: 14 }}>Aztec Mainnet</span>}
  />
)

export const DisabledRow = () => (
  <SettingsRow icon="fingerprint" label="Face ID unlock" disabled trailing={<RowChevron />} />
)
