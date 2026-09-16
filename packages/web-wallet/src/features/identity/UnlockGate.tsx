import { useEffect, useRef, useState, type ReactNode } from "react"
import { Navigate } from "react-router-dom"
import type { SignInRoute } from "@obsidion/core/types"
import { useAccountContext, useAztecContext } from "@obsidion/front-core"
import { getConfig } from "../../config/env"
import { isDemoMode } from "../../dev/demoFlag"
import { failureCode, fireEvent } from "../../lib/analytics"
import {
  type PhoneReach,
  currentDevicePosture,
  isPasskeyCancelled,
  isPasskeyPolicyError,
} from "@obsidion/passkey-web"
import { PrimaryGradientButton } from "@obsidion/web-ds"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { mismatchVerdictOf, type MismatchVerdict } from "../../platform/auth/WebAlphaAuthService"
import { hasRecordFor } from "../../platform/auth/WebPasskeyIdentityMap"
import { getActiveCredentialId } from "../../platform/storage/activeStorage"
import { useAsyncAction } from "../../ui/hooks"
import { BootSplash } from "../../ui/PxeBoot"
import { PasskeyRefusal, STORED_ADDRESS_MISMATCH, type RefusalState } from "./PasskeyRefusal"
import { RoutePicker } from "./PhoneSteps"
import { signOut } from "./signOut"

/**
 * Holds the wallet surface until the account is unlocked. A session whose cached key proves out
 * never lands here: the auth service restores it before front-core asks. The locked pane is the
 * no-cache case (a fresh browser, a sign-out, a cache that failed its checks): the user picks which
 * device answers — this computer, a phone, a security key — and one passkey assertion re-derives the
 * key, verified against this browser's record through the wallet's pure address derivation
 * (`unlock`), then front-core's `retryUnlock` installs the account. A device whose AccountStorage
 * record is gone, or whose active passkey has no record here, is routed to /enter.
 */
export function UnlockGate({ children }: { children: ReactNode }) {
  const { obsidionAccount, accountExists, unlockError, retryUnlock } = useAccountContext()
  const { obsidionWallet } = useAztecContext()
  const { busy, run } = useAsyncAction()
  const [refusal, setRefusal] = useState<RefusalState & { verdict?: MismatchVerdict; tried?: SignInRoute }>()
  const [toEnter, setToEnter] = useState(false)
  const [choice, setChoice] = useState<{ reach: PhoneReach; suggested?: SignInRoute }>()
  const attempt = useRef<AbortController | undefined>(undefined)
  const isLaptop = currentDevicePosture() === "laptop"

  const locked = Boolean(unlockError) && Boolean(obsidionWallet)
  // A laptop probes once the locked pane is actionable, so the picker knows what to disable and
  // pre-select before the first click. A phone has no route to pick, so it needs no probe.
  useEffect(() => {
    if (!locked || choice || !isLaptop) return
    let live = true
    void (async () => {
      const service = getAuthService()
      const [reach, suggested] = await Promise.all([
        service.probePhoneReach().catch(() => "unknown" as PhoneReach),
        service.suggestedRoute(await service.rootCredentialId()).catch(() => undefined),
      ])
      if (live) setChoice({ reach: reach ?? "unknown", suggested })
    })()
    return () => {
      live = false
    }
  }, [locked, choice, isLaptop])

  // Demo mode holds the master key in memory but builds no account contract — there is no PXE.
  if (obsidionAccount || isDemoMode()) return <>{children}</>
  if (accountExists === false || toEnter) return <Navigate to="/enter" replace />
  const credentialId = getActiveCredentialId()
  if (accountExists && (!credentialId || !hasRecordFor(getConfig().rpId, credentialId))) {
    return <Navigate to="/enter" replace />
  }
  if (!unlockError || !obsidionWallet) return <BootSplash />

  const unlock = (route?: SignInRoute) => {
    setRefusal(undefined)
    // A newer pick supersedes the attempt behind any open prompt: its abort tears that prompt down
    // and lets the service start a fresh flight rather than a second, competing one.
    attempt.current?.abort()
    const controller = new AbortController()
    attempt.current = controller
    void run(async () => {
      try {
        await getAuthService().unlock(
          (msk, pubkeyHex) =>
            obsidionWallet
              .deriveAccountAddress(msk, pubkeyHex)
              .then((address) => address.toString()),
          { route, signal: controller.signal },
        )
      } catch (e) {
        if (isPasskeyCancelled(e)) return
        if (e instanceof Error && e.name === "NoPasskeySessionError") {
          setToEnter(true)
          return
        }
        // The session moved while the prompt was open: its owner (a commit here, the guard's reload
        // after another tab's change) settles the screen.
        if (e instanceof Error && e.name === "SessionChangedError") return
        // A record we hold no longer reproduces from this passkey: our own refusal row, with the
        // routes that can still open it and the verdict that picks the copy.
        const verdict = mismatchVerdictOf(e)
        if (verdict) {
          fireEvent("action_failed", { action: "identity:unlock", code: failureCode(e) })
          setRefusal({ name: STORED_ADDRESS_MISMATCH, message: "", verdict, tried: route })
          return
        }
        if (isPasskeyPolicyError(e)) {
          fireEvent("action_failed", { action: "identity:unlock", code: failureCode(e) })
          setRefusal({ name: e.name, message: e.message, tried: route })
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
    <button
      type="button"
      className="zkm-btn-reset zkm-pressable ww-invite-pill"
      data-testid="unlock-choose-passkey"
      onClick={chooseAnotherPasskey}
    >
      Use a different passkey
    </button>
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
          verdict={refusal.verdict}
          tried={refusal.tried}
          reach={choice?.reach ?? "unknown"}
          onRoute={isLaptop ? unlock : undefined}
          onRetry={() => unlock(refusal.tried)}
          busy={busy}
          exits={exits}
          testId="unlock-refused"
          retryTestId="unlock-retry"
        />
      ) : !isLaptop ? (
        <div style={{ textAlign: "center", padding: "48px 0 16px" }}>
          <h1 style={{ fontSize: 26, fontWeight: 700, lineHeight: 1.25, margin: "12px 0 8px" }}>
            Welcome back
          </h1>
          <p style={{ color: "var(--text-secondary)", fontSize: 14, lineHeight: 1.45, margin: 0 }}>
            Unlock with the passkey you signed up with. Transactions are approved with it afterwards.
          </p>
          <div style={{ marginTop: 24 }}>
            <PrimaryGradientButton title="Unlock with passkey" isLoading={busy} onClick={() => unlock()} />
          </div>
          <div style={{ marginTop: 12 }}>{exits}</div>
        </div>
      ) : choice ? (
        <RoutePicker suggested={choice.suggested} reach={choice.reach} onPick={unlock} busy={busy} />
      ) : (
        <BootSplash />
      )}
    </div>
  )
}
