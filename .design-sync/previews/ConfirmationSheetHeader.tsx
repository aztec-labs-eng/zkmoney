import { ConfirmationSheetHeader } from "@obsidion/web-ds"

const sheet = { background: "var(--surface-sheet)", borderRadius: 24, padding: "16px 24px" }

export const WithBack = () => (
  <div style={{ width: 360 }}>
    <div style={sheet}>
      <ConfirmationSheetHeader title="Confirm send" onClose={() => {}} />
    </div>
  </div>
)

export const TitleOnly = () => (
  <div style={{ width: 360 }}>
    <div style={sheet}>
      <ConfirmationSheetHeader title="Review request" />
    </div>
  </div>
)
