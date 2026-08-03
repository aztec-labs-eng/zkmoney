import { useEffect, useState } from "react"
import { useNavigate } from "react-router-dom"
import {
  DestructiveActionButton,
  GradientInitialAvatar,
  GradientText,
  GradientToggle,
  PrimaryGradientButton,
  SettingsRow,
  StatusPill,
} from "@obsidion/web-ds"
import { useConfigValue } from "@obsidion/front-core"
import { getConfig } from "../../config/env"
import { useAccountContext } from "@obsidion/front-core"
import { accountNeedsInit } from "../../features/onboarding/accountSetup"
import { clearWalletIdentity, loadWalletIdentity } from "../../features/identity/walletIdentity"
import { useCopy } from "../hooks"
import { useHideBalances } from "../prefs"

function shortAddress(address: string): string {
  return `${address.slice(0, 8)}…${address.slice(-6)}`
}

function TrailingText({ children }: { children: string }) {
  return <span style={{ color: "var(--text-secondary)", fontSize: 14 }}>{children}</span>
}

/** Settings: identity header, privacy/security/general groups, log out. */
export function SettingsScreen() {
  const navigate = useNavigate()
  const config = getConfig()
  const identity = loadWalletIdentity()
  const [hideBal, setHideBal] = useHideBalances()
  const { value: consent, setValue: setConsent } = useConfigValue("analyticsConsent")
  const { copied, copy } = useCopy()
  const [confirmingLogout, setConfirmingLogout] = useState(false)
  // Chain-derived, so it also reads "Complete" for an account initialized by a rail that never
  // touched ClaimFPC. Undefined until the read settles.
  const [setupPending, setSetupPending] = useState<boolean>()
  const { obsidionAccount } = useAccountContext()
  useEffect(() => {
    if (!obsidionAccount) return
    let cancelled = false
    accountNeedsInit(obsidionAccount).then((v) => {
      if (!cancelled) setSetupPending(v)
    })
    return () => {
      cancelled = true
    }
  }, [obsidionAccount])

  const logout = () => {
    // Local sign-out only: the passkey (and the on-chain claim) survive, so
    // /enter recovers this account on the next visit.
    clearWalletIdentity()
    navigate("/claim")
  }

  return (
    <>
      <div style={{ display: "flex", alignItems: "center", gap: 20, marginBottom: 32 }}>
        <GradientInitialAvatar name={identity?.handle ?? "?"} size={72} ringed />
        <div style={{ display: "flex", flexDirection: "column", gap: 6, alignItems: "flex-start" }}>
          <GradientText gradient="title" size={26} weight={700}>
            @{identity?.handle ?? "unknown"}
          </GradientText>
          <StatusPill label="Verified handle" icon="check-seal" iconColor="var(--accent-green)" />
        </div>
      </div>

      <div
        style={{
          maxWidth: 560,
          display: "flex",
          flexDirection: "column",
          gap: "var(--space-24)",
        }}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <span
            className="zkm-type-caption"
            style={{
              color: "var(--text-secondary)",
              letterSpacing: ".1em",
              textTransform: "uppercase",
            }}
          >
            Privacy
          </span>
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 16,
              padding: "16px 20px",
              borderRadius: "var(--radius-12)",
              background: "var(--surface-card)",
            }}
          >
            <SettingsRow
              icon="eye-off"
              label="Hide balances"
              trailing={<GradientToggle isOn={hideBal} onChange={setHideBal} />}
            />
            <SettingsRow
              icon="eye"
              label="Share anonymous usage data"
              trailing={
                <GradientToggle isOn={consent} onChange={(on) => void setConsent(on)} />
              }
            />
          </div>
          <span className="zkm-type-caption" style={{ color: "var(--text-secondary)" }}>
            Anonymous events only — onboarding progress and timings. Never addresses, tags, amounts,
            or anything on-chain.
          </span>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <span
            className="zkm-type-caption"
            style={{
              color: "var(--text-secondary)",
              letterSpacing: ".1em",
              textTransform: "uppercase",
            }}
          >
            Security
          </span>
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 16,
              padding: "16px 20px",
              borderRadius: "var(--radius-12)",
              background: "var(--surface-card)",
            }}
          >
            <SettingsRow
              icon="fingerprint"
              label="Passkey"
              trailing={<TrailingText>Platform authenticator</TrailingText>}
            />
            <SettingsRow
              icon="lock-shield"
              label="Account setup"
              trailing={
                <TrailingText>
                  {setupPending === undefined
                    ? "Checking…"
                    : setupPending
                    ? "Runs with your first transaction"
                    : "Complete"}
                </TrailingText>
              }
            />
          </div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <span
            className="zkm-type-caption"
            style={{
              color: "var(--text-secondary)",
              letterSpacing: ".1em",
              textTransform: "uppercase",
            }}
          >
            General
          </span>
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 16,
              padding: "16px 20px",
              borderRadius: "var(--radius-12)",
              background: "var(--surface-card)",
            }}
          >
            <SettingsRow
              icon="at"
              label="Handle"
              trailing={<TrailingText>{identity ? `@${identity.handle}` : "—"}</TrailingText>}
            />
            <SettingsRow
              icon="wallet"
              label="L2 address"
              onClick={identity ? () => void copy(identity.address) : undefined}
              trailing={
                <TrailingText>
                  {copied ? "Copied" : identity ? shortAddress(identity.address) : "—"}
                </TrailingText>
              }
            />
            <SettingsRow
              icon="link"
              label="Network"
              trailing={<TrailingText>{config.network}</TrailingText>}
            />
          </div>
        </div>

        {confirmingLogout ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <span className="zkm-type-body-sm" style={{ color: "var(--text-secondary)" }}>
              Log out on this device? Your passkey and claimed tag stay intact — you can re-enter
              any time with your passkey.
            </span>
            <div style={{ display: "flex", gap: 12 }}>
              <DestructiveActionButton title="Log out" icon="arrow-right" onClick={logout} />
              <PrimaryGradientButton
                title="Cancel"
                buttonStyle="dark"
                onClick={() => setConfirmingLogout(false)}
              />
            </div>
          </div>
        ) : (
          <DestructiveActionButton
            title="Log out"
            icon="arrow-right"
            onClick={() => setConfirmingLogout(true)}
          />
        )}
      </div>
    </>
  )
}
