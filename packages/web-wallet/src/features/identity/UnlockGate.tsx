import { useState, type ReactNode } from "react"
import { Navigate } from "react-router-dom"
import { useAccountContext, useAztecContext } from "@obsidion/front-core"
import { PrimaryGradientButton } from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { isDemoMode } from "../../dev/demoFlag"
import { failureCode, fireEvent } from "../../lib/analytics"
import { isPasskeyPolicyError } from "../../platform/auth/passkeyErrors"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { hasRecordFor } from "../../platform/auth/WebPasskeyIdentityMap"
import { boundSession } from "../../platform/storage/activeStorage"
import { ForgetBrowserModal } from "../../ui/ForgetBrowserModal"
import { useAsyncAction } from "../../ui/hooks"
import { BootSplash } from "../../ui/PxeBoot"
import { isGateCancelled, useCeremonyGate } from "./ceremonyGate"
import { IosFloorNotice } from "./IosFloorNotice"
import { PasskeyRefusal, type RefusalState } from "./PasskeyRefusal"
import { PhoneSteps } from "./PhoneSteps"
import { signOut } from "./signOut"

/**
 * Holds the wallet surface until the account is unlocked. A session whose
 * cached key proves out never lands here: the auth service restores it before
 * front-core asks. The locked pane is the no-cache case (a fresh browser, a
 * sign-out, a cache that failed its checks): one passkey assertion re-derives
 * the key, the candidate is verified against this browser's record through the
 * wallet's pure address derivation (`unlock`), then front-core's `retryUnlock`
 * installs the recovered account. On a laptop
 * the assertion is a phone ceremony, so the gate shows the phone steps first
 * and starts nothing until the user is ready. A device whose AccountStorage
 * record is gone, or whose active passkey has no record here, is routed to
 * /enter, the full passkey re-entry flow.
 */
export function UnlockGate({ children }: { children: ReactNode }) {
  const { obsidionAccount, accountExists, unlockError, retryUnlock } = useAccountContext()
  const { obsidionWallet } = useAztecContext()
  const { busy, run } = useAsyncAction()
  const { gate, state: gateState, cancel: cancelGate } = useCeremonyGate()
  const [refusal, setRefusal] = useState<RefusalState>()
  const [forgetting, setForgetting] = useState(false)
  const [toEnter, setToEnter] = useState(false)

  // Demo mode holds the master key in memory but builds no account contract — there is no PXE.
  if (obsidionAccount || isDemoMode()) return <>{children}</>
  if (accountExists === false || toEnter) return <Navigate to="/enter" replace />
  // An account record without a passkey record can never unlock here; front-core's mount effect
  // returns without an error in that case, which would otherwise leave the splash up forever.
  const credentialId = boundSession()?.credentialId
  if (accountExists && (!credentialId || !hasRecordFor(getConfig().rpId, credentialId))) {
    return <Navigate to="/enter" replace />
  }
  // Storage probe / auto-restore still in flight — front-core's mount effect
  // sets either obsidionAccount or unlockError when it lands. The wallet is
  // what verifies the recovered key, so no ceremony starts before it exists.
  if (!unlockError || !obsidionWallet) return <BootSplash />

  const unlock = () => {
    setRefusal(undefined)
    void run(async () => {
      try {
        await gate()
        await getAuthService().unlock((msk) =>
          obsidionWallet.deriveAccountAddress(msk).then((address) => address.toString()),
        )
      } catch (e) {
        if (isGateCancelled(e)) return
        if (e instanceof DOMException && (e.name === "NotAllowedError" || e.name === "AbortError"))
          return
        if (e instanceof Error && e.name === "NoPasskeySessionError") {
          setToEnter(true)
          return
        }
        // The session moved while the prompt was open: its owner (a commit here, the guard's
        // reload after another tab's change) settles the screen.
        if (e instanceof Error && e.name === "SessionChangedError") return
        if (isPasskeyPolicyError(e)) {
          fireEvent("action_failed", { action: "identity:unlock", code: failureCode(e) })
          setRefusal({ name: e.name, message: e.message })
          return
        }
        throw e
      }
      await retryUnlock()
    }, "identity:unlock")
  }

  const chooseAnotherPasskey = () => {
    void run(async () => {
      await signOut()
      location.assign("/enter?choose=1")
    }, "identity:choose-passkey")
  }

  const exits = (
    <>
      <button
        type="button"
        className="zkm-btn-reset zkm-pressable ww-invite-pill"
        data-testid="unlock-choose-passkey"
        onClick={chooseAnotherPasskey}
      >
        Use a different passkey
      </button>
      <button
        type="button"
        className="zkm-btn-reset zkm-pressable ww-invite-pill"
        data-testid="unlock-forget-browser"
        onClick={() => setForgetting(true)}
      >
        Forget this browser
      </button>
    </>
  )

  return (
    <div
      style={{
        flex: 1,
        display: "flex",
        flexDirection: "column",
        width: "100%",
        maxWidth: 430,
        margin: "0 auto",
      }}
    >
      {refusal ? (
        <PasskeyRefusal
          error={refusal}
          onRetry={unlock}
          busy={busy}
          exits={exits}
          testId="unlock-refused"
          retryTestId="unlock-retry"
        />
      ) : gateState.kind === "awaiting-action" ? (
        <PhoneSteps onContinue={gateState.proceed} onCancel={cancelGate} />
      ) : (
        <>
          <div style={{ textAlign: "center", padding: "48px 0 16px" }}>
            <h1 style={{ fontSize: 26, fontWeight: 700, lineHeight: 1.25, margin: "12px 0 8px" }}>
              Welcome back
            </h1>
            <p
              style={{ color: "var(--text-secondary)", fontSize: 14, lineHeight: 1.45, margin: 0 }}
            >
              Unlock with the phone that holds your passkey. Transactions are approved with the
              passkey afterwards: on this computer when it holds a synced copy, otherwise on your
              phone.
            </p>
            <IosFloorNotice />
          </div>
          <div style={{ marginTop: "auto", padding: "24px 0" }}>
            <PrimaryGradientButton title="Unlock with passkey" isLoading={busy} onClick={unlock} />
          </div>
        </>
      )}
      {forgetting && <ForgetBrowserModal onClose={() => setForgetting(false)} />}
    </div>
  )
}
