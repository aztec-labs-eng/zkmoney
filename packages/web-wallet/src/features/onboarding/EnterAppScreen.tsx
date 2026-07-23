import { useRef, useState } from "react"
import { useNavigate, useSearchParams } from "react-router-dom"
import { useAccountContext, useAztecContext } from "@obsidion/front-core"
import type { ObsidionAccount } from "@obsidion/sdk"
import { PrimaryGradientButton, TextField, Toast } from "@obsidion/web-ds"
import { loadConfig } from "../../config/env"
import { saveWalletIdentity } from "../identity/walletIdentity"
import { confirmTag, enterWithPasskey, type EnteredClaim } from "./oxideOnboarding"
import { OnboardingFrame } from "./OnboardingFrame"
import { PasskeyBenefits } from "./steps/PasskeyStep"

const config = loadConfig()

const HANDLE_RE = /^[A-Za-z0-9_]{1,15}$/

type Phase = "start" | "confirm" | "unclaimed"

/**
 * Returning user (/enter): passkey-first. The assertion re-derives the account
 * and the claim is found on the L1 Registry — the tag is typed only when no
 * claim link / session supplied it, and only to NAME the claim (the chain
 * stores its hash).
 */
export function EnterAppScreen() {
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const { obsidionWallet } = useAztecContext()
  const { setObsidionAccount } = useAccountContext()
  const [phase, setPhase] = useState<Phase>("start")
  const [handle, setHandle] = useState(params.get("handle") ?? "")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const validHandle = HANDLE_RE.test(handle)
  // A recovered-but-unnamed claim + its rebuilt account, threaded to the confirm step.
  const claimRef = useRef<EnteredClaim | undefined>(undefined)
  const accountRef = useRef<ObsidionAccount | undefined>(undefined)

  const finish = (account: ObsidionAccount, entered: { handle: string; address: string }) => {
    setObsidionAccount(account)
    saveWalletIdentity({ ...entered, claimedAt: Date.now() })
    navigate("/")
  }

  const run = async (fn: () => Promise<void>) => {
    setBusy(true)
    setError(undefined)
    try {
      await fn()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const enter = () =>
    run(async () => {
      if (!obsidionWallet) throw new Error("wallet not ready — try again in a moment")
      const result = await enterWithPasskey(obsidionWallet, config, validHandle ? handle : undefined)
      if (result.entered) {
        finish(result.account, { handle: result.handle, address: result.address })
      } else if (result.reason === "confirm") {
        claimRef.current = result.entered_claim
        accountRef.current = result.account
        setPhase("confirm")
      } else {
        setPhase("unclaimed")
      }
    })

  const confirm = () =>
    run(async () => {
      if (!claimRef.current || !accountRef.current) throw new Error("assert the passkey first")
      finish(accountRef.current, confirmTag(claimRef.current, handle))
    })

  return (
    <OnboardingFrame
      cta={
        phase === "start" ? (
          <PrimaryGradientButton title="Continue with passkey" isLoading={busy} onClick={enter} />
        ) : phase === "confirm" ? (
          <>
            <TextField
              label="Your @tag"
              placeholder="honktheg00se"
              autoFocus
              value={handle}
              onChange={(v) => setHandle(v.replace(/^@/, "").toLowerCase())}
              error={handle && !validHandle ? "1–15 letters, digits or underscores" : undefined}
              onSubmit={() => validHandle && !busy && confirm()}
            />
            <PrimaryGradientButton
              title="Confirm"
              isLoading={busy}
              isDisabled={!validHandle}
              onClick={confirm}
            />
          </>
        ) : (
          <PrimaryGradientButton title="Claim your @tag" onClick={() => navigate("/claim")} />
        )
      }
    >
      {phase === "unclaimed" ? (
        <>
          <h1 style={{ fontSize: 26, fontWeight: 700, lineHeight: 1.25, margin: "12px 0 8px" }}>
            No tag claimed yet
          </h1>
          <p style={{ color: "var(--text-secondary)", fontSize: 14, lineHeight: 1.45, margin: "0 0 24px" }}>
            This passkey works, but it hasn't claimed a zk.money @tag. Claim one to set up your
            account.
          </p>
        </>
      ) : (
        <>
          <h1 style={{ fontSize: 26, fontWeight: 700, lineHeight: 1.25, margin: "12px 0 8px" }}>
            {phase === "confirm" ? "Account found" : "Welcome back"}
          </h1>
          <p style={{ color: "var(--text-secondary)", fontSize: 14, lineHeight: 1.45, margin: "0 0 24px" }}>
            {phase === "confirm"
              ? "Your claim is on-chain and your passkey checks out. Type your @tag to finish — for privacy, the chain only stores its fingerprint."
              : "Use the passkey you saved when you claimed your @tag to enter your account — even on a fresh browser."}
          </p>
        </>
      )}
      {phase === "start" && <PasskeyBenefits />}
      {error && (
        <div style={{ marginTop: 16 }}>
          <Toast kind="error" message={error} onDismiss={() => setError(undefined)} />
        </div>
      )}
    </OnboardingFrame>
  )
}
