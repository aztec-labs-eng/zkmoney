import { useState } from "react"
import {
  ChoiceCardGroup,
  ConfirmationSheetDetailRow,
  GradientText,
  GradientToggle,
  PrimaryGradientButton,
  TitledGlassRowCard,
} from "@obsidion/web-ds"
import { shortAddress } from "../../domain"
import { useServices } from "../../services/ServicesContext"
import { usePrefs } from "../../state/PrefsProvider"
import { useSession } from "../../state/SessionProvider"
import { EnvTimeline } from "./EnvTimeline"

export function SettingsScreen() {
  const { submissionWallet, diagnostics } = useServices()
  const { account } = useSession()
  const { expertMode, toggleExpertMode } = usePrefs()
  const [wallet, setWallet] = useState(() => submissionWallet.current())
  const [connecting, setConnecting] = useState(false)

  const chooseWallet = async (value: string) => {
    if (value === "injected") {
      setConnecting(true)
      try {
        await submissionWallet.useInjected()
      } finally {
        setConnecting(false)
      }
    } else {
      submissionWallet.useBootstrap()
    }
    setWallet(submissionWallet.current())
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
      <div className="rk-page-head">
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <GradientText gradient="title" size={26}>
            Settings
          </GradientText>
          <span className="zkm-type-body" style={{ color: "var(--text-secondary)" }}>
            Environments, endpoints and how things get submitted
          </span>
        </div>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <span className="zkm-type-section">Version timeline</span>
        <EnvTimeline />
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <span className="zkm-type-section">Submission wallet</span>
        <span className="zkm-type-body" style={{ color: "var(--text-secondary)" }}>
          The L1 wallet that pays gas when you self-submit.
        </span>
        <ChoiceCardGroup
          value={wallet.type === "injected" ? "injected" : "bootstrap"}
          onChange={chooseWallet}
          options={[
            {
              value: "bootstrap",
              title: "Bootstrap wallet",
              description: "Derived from your master secret. Fund it with a little ETH for gas.",
              icon: "key",
              meta: wallet.type === "bootstrap-eoa" ? shortAddress(wallet.address) : undefined,
            },
            {
              value: "injected",
              title: connecting ? "Connecting…" : "Browser wallet",
              description: "Any injected EIP-1193 wallet, e.g. MetaMask or Rabby.",
              icon: "wallet",
              meta: wallet.type === "injected" ? shortAddress(wallet.address) : undefined,
            },
          ]}
        />
      </div>

      <TitledGlassRowCard title="Connection">
        <ConfirmationSheetDetailRow label="Account" value={account?.label ?? "Not connected"} />
        <ConfirmationSheetDetailRow
          label="Signing method"
          value={account?.method === "master-secret" ? "Imported master secret" : "Passkey"}
        />
      </TitledGlassRowCard>

      <TitledGlassRowCard title="Expert mode">
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 16,
          }}
        >
          <span className="zkm-type-body" style={{ color: "var(--text-secondary)" }}>
            Reveal raw addresses, hashes and calldata on every flow, for verifying against
            Etherscan.
          </span>
          <GradientToggle isOn={expertMode} onChange={toggleExpertMode} />
        </div>
      </TitledGlassRowCard>

      <TitledGlassRowCard title="Diagnostics">
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <span className="zkm-type-body" style={{ color: "var(--text-secondary)" }}>
            A privacy-scrubbed JSON bundle of what this kit can see, for handing to support when a
            flow dead-ends.
          </span>
          <PrimaryGradientButton
            title="Export diagnostic bundle"
            buttonStyle="dark"
            onClick={() => diagnostics.exportBundle({ scope: "settings" })}
          />
        </div>
      </TitledGlassRowCard>
    </div>
  )
}
