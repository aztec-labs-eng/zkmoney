import { OnchainPrivacyBanner } from "@obsidion/web-ds"

export const Default = () => (
  <div style={{ width: 360 }}>
    <OnchainPrivacyBanner />
  </div>
)

export const PaylinkCopy = () => (
  <div style={{ width: 360 }}>
    <OnchainPrivacyBanner
      title="Unlinkable by design"
      body="Each payment link spends from a fresh note. Claimers never learn your balance or history."
    />
  </div>
)
