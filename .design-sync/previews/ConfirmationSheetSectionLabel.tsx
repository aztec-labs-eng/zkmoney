import {
  ConfirmationSheetDetailRow,
  ConfirmationSheetPartyCard,
  ConfirmationSheetSectionLabel,
  GradientInitialAvatar,
} from "@obsidion/web-ds"

const sheet = { background: "var(--surface-sheet)", borderRadius: 24, padding: 24 }

export const AboveWhoCard = () => (
  <div style={{ width: 360 }}>
    <div style={{ ...sheet, display: "flex", flexDirection: "column", gap: 8 }}>
      <ConfirmationSheetSectionLabel>To</ConfirmationSheetSectionLabel>
      <ConfirmationSheetPartyCard
        name="@cyphergirl"
        handle="zk.money"
        trailingText="$25.00"
        avatar={<GradientInitialAvatar name="cyphergirl" size={40} />}
      />
    </div>
  </div>
)

export const AboveDetails = () => (
  <div style={{ width: 360 }}>
    <div style={{ ...sheet, display: "flex", flexDirection: "column", gap: 8 }}>
      <ConfirmationSheetSectionLabel>Details</ConfirmationSheetSectionLabel>
      <div>
        <ConfirmationSheetDetailRow label="Fee" value="$0.02" />
        <ConfirmationSheetDetailRow label="Time" value="~30s" />
      </div>
    </div>
  </div>
)
