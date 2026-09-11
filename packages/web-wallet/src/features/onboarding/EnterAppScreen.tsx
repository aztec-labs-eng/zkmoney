import { useEffect, useRef, useState } from "react"
import { useNavigate, useSearchParams } from "react-router-dom"
import { normalizeTag, useAccountContext, useAztecContext } from "@obsidion/front-core"
import type { ObsidionAccount } from "@obsidion/sdk"
import { getConfig } from "../../config/env"
import { failureCode, fireEvent } from "../../lib/analytics"
import { NoWalletForPasskeyError, isPasskeyPolicyError } from "@obsidion/passkey-web"
import { getActiveStorageId } from "../../platform/storage/activeStorage"
import { useAsyncAction, useNextRoute } from "../../ui/hooks"
import { checkAdmission } from "../identity/admission"
import { isGateCancelled, useCeremonyGate } from "../identity/ceremonyGate"
import { IosBrowserNotice, useIosNonSafari } from "../identity/IosBrowserNotice"
import { IosFloorNotice } from "../identity/IosFloorNotice"
import {
  ADMISSION_UNAVAILABLE,
  GRANTED_REGISTRATION,
  PasskeyRefusal,
  QUEUED_REGISTRATION,
  type RefusalState,
} from "../identity/PasskeyRefusal"
import { PhoneSteps } from "../identity/PhoneSteps"
import { saveWalletIdentity } from "../identity/walletIdentity"
import { peekClaimStash } from "../paylink/claimStash"
import { confirmTag, enterWithPasskey, type EnteredClaim } from "./oxideOnboarding"
import { InvitationChrome } from "./InvitationChrome"
import { OnboardingSpinnerBody } from "./OnboardingCard"
import { ConfirmTagModal } from "./steps/ConfirmTagModal"
import { InvitationStep } from "./steps/InvitationStep"

/**
 * Returning user (/enter): as soon as the wallet is ready a phone opens the native passkey prompt
 * and a laptop holds at the phone steps until Continue — no page of its own. The assertion
 * re-derives the account and the claim is found on the L1
 * Registry; when no claim link supplied the tag, the invitation page asks for the handle
 * again, only to NAME the claim (the chain stores its hash). A cancelled prompt returns to
 * /claim. A refusal from the passkey policy (wrong device, device-bound key, no wallet found for
 * the key) stays here with the reason and a retry, and so does any other failure (an anchor that
 * could not answer, a record mismatch): none of those is a reason to create an account.
 */
export function EnterAppScreen() {
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const config = getConfig()
  const { obsidionWallet } = useAztecContext()
  const { setObsidionAccount } = useAccountContext()
  // Router state normally, and the URL when this screen replaced its own document. Only a path
  // inside the wallet counts: as a URL the destination is anyone's to write.
  const routedNext = useNextRoute() ?? params.get("next") ?? undefined
  // A leading `//` or `/\` is another origin, not a path — browsers read both as protocol-relative.
  const next = /^\/(?![/\\])/.test(routedNext ?? "") ? routedNext : undefined
  const handle = normalizeTag(params.get("handle") ?? "") ?? ""
  // Dev-only `/enter?mock=confirm`: opens the confirm-tag modal with no passkey prompt.
  const mock = import.meta.env.DEV && params.get("mock") === "confirm"
  const [confirming, setConfirming] = useState(mock)
  // A stashed paylink is why most visitors reach this screen. Say so, so the passkey prompt reads
  // as the step between them and the money rather than an unexplained interruption.
  const [claimPending] = useState(() => !!peekClaimStash())
  const [error, setError] = useState<string>()
  // `name` is the error's stable name (`"error"` for anything the policy did not raise).
  const [refusal, setRefusal] = useState<RefusalState>()
  // A refusal is not an error to report, but it is a failed entry for the funnel.
  const refuse = (e: Error) => {
    fireEvent("action_failed", { action: "enter", code: failureCode(e) })
    setRefusal({ name: e.name, message: e.message })
  }
  const { busy, run } = useAsyncAction()
  const { gate, state: gateState, cancel: cancelGate } = useCeremonyGate()
  // `?choose=1`: the user asked for a different passkey, so no cached key answers and the browser
  // lists all of them.
  const chooser = params.get("choose") === "1"
  // A recovered-but-unnamed claim + its rebuilt account, threaded to the confirm step.
  const claimRef = useRef<EnteredClaim | undefined>(undefined)
  const accountRef = useRef<ObsidionAccount | undefined>(undefined)

  const claimRoute = (search: string) =>
    navigate(`/claim${search}`, { replace: true, ...(next ? { state: { next } } : {}) })
  // Zero-argument on purpose: it is handed straight to click handlers, which would otherwise pass
  // the event as the search string.
  const toClaim = () => claimRoute("")

  // The waitlist reports a position when it has one, and the wording only names it then.
  const queuedMessage = (position: number | null) =>
    `This passkey signed up and your tag is held for you${
      position === null ? "" : `. You're number ${position.toLocaleString()} in line`
    }. Pick it back up below to deposit and skip the queue.`

  // The account active when this screen opened. Entering a different one must reload, like
  // logout(): the front-core store singletons still cache the previous account's state.
  const previousStorageId = useRef(getActiveStorageId())

  /**
   * This screen again, for the account recovery just committed. The tag and the destination come
   * along; the chooser flag does not, so the reloaded document opens from the cached key instead
   * of asking for another passkey.
   */
  const enterAgain = () => {
    const carried = new URLSearchParams(params)
    carried.delete("choose")
    carried.delete("next")
    if (next) carried.set("next", next)
    const query = carried.toString()
    return query ? `/enter?${query}` : "/enter"
  }

  // A name is required, not optional: an account without one has no route it can pay for, so it
  // never reaches the wallet at all.
  const finish = async (account: ObsidionAccount, entered: { handle: string; address: string }) => {
    setObsidionAccount(account)
    await saveWalletIdentity({ ...entered, claimedAt: Date.now() })
    // Replace: onboarding panes must never be back targets once in the wallet (useBack pops history).
    // A stashed inbound paylink claims on Home (ClaimLinkModal), not back on /link's split layout.
    navigate(peekClaimStash() ? "/" : next ?? "/", { replace: true })
  }

  /**
   * Whether this attempt forces a fresh ceremony past the cache. `?choose=1` sets it for the whole
   * visit; asking for the chooser sets it from then on, so a retry after a refusal still asks
   * rather than resolving the cache and returning the user to the account they are leaving. A ref,
   * not state: the action reads it in the same tick the chooser sets it, and every caller — the
   * arrival effect, the chooser, and the refusal card's retry — shares the one value.
   */
  const chooserRef = useRef(chooser)

  const enter = () => {
    let settled = false
    setRefusal(undefined)
    void run(async () => {
      let result
      try {
        result = await enterWithPasskey(obsidionWallet!, config, handle || undefined, {
          gate,
          chooser: chooserRef.current,
        })
      } catch (e) {
        // Backed out before the prompt: the Cancel button navigates itself, and an unmount must not
        // navigate at all.
        if (isGateCancelled(e)) {
          settled = true
          return
        }
        // User dismissed the native prompt — back to /claim without an error toast.
        if (e instanceof DOMException && (e.name === "NotAllowedError" || e.name === "AbortError"))
          return
        settled = true
        if (isPasskeyPolicyError(e)) {
          refuse(e)
          return
        }
        // Reported, but the user stays: /claim would mint a second account for someone who has one.
        setRefusal({
          name: "error",
          message: "Couldn't check this passkey against the network. Try again.",
        })
        throw e
      }
      settled = true
      // Recovery commits the account it found, which moves the storage pointer under record stores
      // this document has already loaded. There is no way to release them in place, so the document
      // is replaced as soon as the switch is known — before anything reads a record.
      if (previousStorageId.current && previousStorageId.current !== getActiveStorageId()) {
        location.assign(enterAgain())
        return
      }
      if (result.entered) {
        await finish(result.account, { handle: result.handle, address: result.address })
      } else if (result.reason === "unknown") {
        refuse(new NoWalletForPasskeyError())
      } else if (result.reason === "confirm") {
        claimRef.current = result.claim
        accountRef.current = result.account
        setConfirming(true)
      } else {
        // A recovered account with no name has nothing to open — every route that moves money sits
        // behind a registered name — so the way on is always the signup. The waitlist is asked to
        // decide which of these is true, not whether to admit anyone, which is also why nothing
        // here reads which probe recognised the key.
        const check = await checkAdmission(
          result.bootstrap,
          result.account.getAddress().toString(),
          "enter",
        )
        if (check.status === "unknown") {
          // A key the waitlist has never seen: an ordinary signup, not a resumption.
          toClaim()
        } else if (check.status === "unavailable") {
          setRefusal({ name: ADMISSION_UNAVAILABLE, message: "" })
        } else {
          // Through the queue or still in it: either way a tag is held, and the exit picks that
          // reservation back up rather than starting a signup from nothing.
          setRefusal(
            check.status === "granted"
              ? { name: GRANTED_REGISTRATION, message: "" }
              : { name: QUEUED_REGISTRATION, message: queuedMessage(check.queuePosition) },
          )
        }
      }
    }, "enter").then(() => {
      if (!settled) toClaim()
    })
  }

  // Held on an iOS browser other than Safari: the notice is only readable before the native sheet
  // opens, so there the user opens the prompt themselves.
  const nonSafari = useIosNonSafari()
  const autoFired = useRef(false)
  useEffect(() => {
    if (autoFired.current || !obsidionWallet || mock || nonSafari !== false) return
    autoFired.current = true
    enter()
  }, [obsidionWallet, nonSafari])

  const confirm = (typed: string) => {
    setError(undefined)
    let entered: ReturnType<typeof confirmTag>
    try {
      entered = confirmTag(claimRef.current!, typed)
    } catch (e) {
      setError(`Couldn't match that tag${e instanceof Error ? ` — ${e.message}` : ""}. Try again.`)
      return
    }
    void finish(accountRef.current!, entered).catch(() =>
      setError("Couldn't finish signing in. Try again."),
    )
  }

  // These two cards leave for a signup already begun rather than a new one: the tag is reserved
  // under this account's own key, and the claim server settles that when it is submitted.
  const resuming = refusal?.name === QUEUED_REGISTRATION || refusal?.name === GRANTED_REGISTRATION

  if (refusal && !confirming) {
    return (
      <InvitationChrome>
        <div className="ww-passkey-sheet">
          <IosFloorNotice />
          <IosBrowserNotice />
          <PasskeyRefusal
            error={refusal}
            onRetry={enter}
            busy={busy}
            testId="enter-refused"
            retryTestId="enter-retry"
            exits={
              <button
                type="button"
                className="zkm-btn-reset zkm-pressable ww-invite-pill"
                data-testid="enter-cancel"
                onClick={() => claimRoute(resuming ? "?resume=1" : "")}
              >
                {resuming ? "Continue signing up" : "Cancel sign-in"}
              </button>
            }
          />
        </div>
      </InvitationChrome>
    )
  }
  if (gateState.kind === "awaiting-action" && !confirming) {
    return (
      <InvitationChrome>
        <div className="ww-passkey-sheet">
          <PhoneSteps
            onContinue={() => gateState.proceed()}
            onCancel={() => {
              cancelGate()
              toClaim()
            }}
            cancelLabel="Cancel sign-in"
            reach={gateState.reach}
          />
        </div>
      </InvitationChrome>
    )
  }
  if (!confirming) {
    return (
      <InvitationChrome>
        <div className="ww-passkey-sheet">
          <div className="ww-invite-spinner" data-testid="enter-passkey">
            <IosFloorNotice />
            {claimPending && (
              <p className="ww-paylink-summary__caption">Your payment is waiting to be claimed.</p>
            )}
            {nonSafari && !busy ? (
              <>
                <IosBrowserNotice onContinue={enter} />
                <button
                  type="button"
                  className="zkm-btn-reset zkm-pressable ww-invite-pill"
                  data-testid="enter-browser-cancel"
                  onClick={toClaim}
                >
                  Cancel sign-in
                </button>
              </>
            ) : (
              <OnboardingSpinnerBody
                label="Signing in with passkey..."
                cancelLabel="Cancel sign-in"
                onCancel={toClaim}
              />
            )}
          </div>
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
      <>
        <ConfirmTagModal
          initialHandle={handle}
          error={error}
          onConfirm={confirm}
          onShowPasskeys={() => {
            setConfirming(false)
            chooserRef.current = true
            enter()
          }}
          onClose={toClaim}
        />
      </>
    </InvitationChrome>
  )
}
