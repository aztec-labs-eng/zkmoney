import { useEffect, useRef, useState } from "react"
import { useNavigate, useSearchParams } from "react-router-dom"
import { isValidTag, normalizeTag, useAccountContext, useAztecContext } from "@obsidion/front-core"
import type { ObsidionAccount } from "@obsidion/sdk"
import { getConfig } from "../../config/env"
import { getActiveStorageId } from "../../platform/storage/activeStorage"
import { useAsyncAction, useNextRoute } from "../../ui/hooks"
import { checkAdmission } from "../identity/admission"
import { saveWalletIdentity } from "../identity/walletIdentity"
import { peekClaimStash } from "../paylink/claimStash"
import { decodeLink } from "../paylink/sponsoredPaylink"
import { confirmTag, enterWithPasskey, type EnteredClaim } from "./oxideOnboarding"
import { InvitationChrome } from "./InvitationChrome"
import { OnboardingSpinnerBody } from "./OnboardingCard"
import { ConfirmTagModal } from "./steps/ConfirmTagModal"
import { InvitationStep } from "./steps/InvitationStep"

/**
 * Returning user (/enter): the native passkey prompt opens as soon as the wallet is ready — no
 * page of its own. The assertion re-derives the account and the claim is found on the L1
 * Registry; when no claim link supplied the tag, the invitation page asks for the handle
 * again, only to NAME the claim (the chain stores its hash). A cancelled or failed prompt,
 * or a passkey with no claim, returns to /claim.
 */
export function EnterAppScreen() {
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const config = getConfig()
  const { obsidionWallet } = useAztecContext()
  const { setObsidionAccount } = useAccountContext()
  const next = useNextRoute()
  const handle = normalizeTag(params.get("handle") ?? "")
  // Dev-only `/enter?mock=confirm`: opens the confirm-tag modal with no passkey prompt.
  const mock = import.meta.env.DEV && params.get("mock") === "confirm"
  const [confirming, setConfirming] = useState(mock)
  // A stashed paylink is why most visitors reach this screen. Name the amount, so the passkey
  // prompt reads as the step between them and the money rather than an unexplained interruption.
  const [claimAmount] = useState(() => {
    const fragment = peekClaimStash()
    if (!fragment) return undefined
    try {
      return decodeLink(fragment).amount
    } catch {
      return undefined
    }
  })
  const [error, setError] = useState<string>()
  const { busy, run } = useAsyncAction()
  // A recovered-but-unnamed claim + its rebuilt account, threaded to the confirm step.
  const claimRef = useRef<EnteredClaim | undefined>(undefined)
  const accountRef = useRef<ObsidionAccount | undefined>(undefined)

  const toClaim = () => navigate("/claim", { replace: true, ...(next ? { state: { next } } : {}) })

  // The account active when this screen opened. Entering a different one must reload, like
  // logout(): the front-core store singletons still cache the previous account's state.
  const previousStorageId = useRef(getActiveStorageId())

  const finish = (account: ObsidionAccount, entered: { handle?: string; address: string }) => {
    setObsidionAccount(account)
    saveWalletIdentity({ ...entered, claimedAt: Date.now() })
    if (previousStorageId.current && previousStorageId.current !== getActiveStorageId()) {
      location.assign(peekClaimStash() ? "/" : next ?? "/")
      return
    }
    // Replace: onboarding panes must never be back targets once in the wallet (useBack pops history).
    // A stashed inbound paylink claims on Home (ClaimLinkModal), not back on /link's split layout.
    navigate(peekClaimStash() ? "/" : next ?? "/", { replace: true })
  }

  const enter = () => {
    let settled = false
    void run(async () => {
      let result
      try {
        result = await enterWithPasskey(
          obsidionWallet!,
          config,
          isValidTag(handle) ? handle : undefined,
        )
      } catch (e) {
        // User dismissed the native prompt — back to /claim without an error toast.
        if (e instanceof DOMException && (e.name === "NotAllowedError" || e.name === "AbortError"))
          return
        throw e
      }
      settled = true
      if (result.entered) {
        finish(result.account, { handle: result.handle, address: result.address })
      } else if (result.reason === "confirm") {
        claimRef.current = result.claim
        accountRef.current = result.account
        setConfirming(true)
      } else {
        // No Registry record: a nameless account re-enters when admission allows (same decision
        // as at signup); anyone still in line goes to /claim, whose steps handle the wait.
        const check = await checkAdmission(
          result.bootstrap,
          result.account.getAddress().toString(),
          "enter",
        )
        if (check.status === "granted") {
          finish(result.account, { address: result.account.getAddress().toString() })
        } else {
          toClaim()
        }
      }
    }, "enter").then(() => {
      if (!settled) toClaim()
    })
  }

  const autoFired = useRef(false)
  useEffect(() => {
    if (autoFired.current || !obsidionWallet || mock) return
    autoFired.current = true
    enter()
  }, [obsidionWallet])

  const confirm = (typed: string) => {
    setError(undefined)
    try {
      finish(accountRef.current!, confirmTag(claimRef.current!, typed))
    } catch (e) {
      setError(`Couldn't match that tag${e instanceof Error ? ` — ${e.message}` : ""}. Try again.`)
    }
  }

  if (!confirming) {
    return (
      <InvitationChrome>
        <div className="ww-invite-spinner" data-testid="enter-passkey">
          {claimAmount && (
            <p className="ww-paylink-summary__caption">${claimAmount} is waiting to be claimed.</p>
          )}
          <OnboardingSpinnerBody
            label="Signing in with passkey..."
            cancelLabel="Cancel sign-in"
            onCancel={toClaim}
          />
        </div>
      </InvitationChrome>
    )
  }
  return (
    <InvitationChrome>
      <InvitationStep
        initialHandle={handle || undefined}
        busy={busy}
        onUnlock={() => {}}
        onCancelSignIn={toClaim}
      />
      <div className="ww-modal-overlay">
        <ConfirmTagModal
          initialHandle={handle}
          error={error}
          onConfirm={confirm}
          onShowPasskeys={() => {
            setConfirming(false)
            enter()
          }}
          onClose={toClaim}
        />
      </div>
    </InvitationChrome>
  )
}
