import { useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import {
  isPaylinkWindowRevert,
  useAztecContext,
  useContractServiceContext,
} from "@obsidion/front-core"
import { provingProgress } from "@obsidion/proving-progress"
import { EmailMismatchError, nextOperationId } from "@obsidion/sdk"
import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import { showErrorModal, showReportableError } from "../../errors/errorModal"
import { failureCode, fireEvent } from "../../lib/analytics"
import { openNotificationsPanel } from "../../ui/NotificationsPanel"
import { trackClaimProgress } from "../notifications/txProgress"
import { SubmittedTxError, UNCONFIRMED_NOTICE, isFlowCancelled } from "../provingGate"
import type { WithdrawStage } from "../withdraw/withdrawGateway"
import { usePolledChainSeconds } from "./chainTime"
import {
  ClaimLinkModal,
  ClaimProvingModal,
  type ClaimBeat,
  type ClaimStage,
} from "./ClaimLinkModal"
import { ClaimToL1Modal, type ClaimToL1Choice } from "./ClaimToL1Modal"
import { isPaylinkNotYetClaimable, PAYLINK_NOT_CLAIMABLE_YET_MESSAGE } from "./claimWindow"
import { clearClaimStash } from "./claimStash"
import { obtainEmailClaimProof } from "./emailClaim"
import { watchLink } from "./linkStatus"
import {
  ClaimAlreadySentError,
  claimLinkToL1,
  planLinkClaimSwap,
  claimSponsoredLink,
  decodeLink,
  emitLinkOpened,
  refuseClaimedLink,
  type SponsoredPaylinkDeps,
  type ViewLinkDeps,
} from "./sponsoredPaylink"
import type { PaymentLink } from "./types"
import { usePaylinkDeps } from "./usePaylinkDeps"

export interface ClaimLinkFlow {
  /** The claim prompt, or the sheet for the beats that need the user, when one is on screen. */
  modal: ReactNode
}

/**
 * Claim lifecycle for an inbound paylink (ULT-671 pages 6–7). The prompt gives way to the claim
 * sheet for the beats that need the user present (Google sign-in, the zkJWT prove, the passkey).
 * The passkey ceremony is the last of those, so the sheet closes as it ends: the proof finishes
 * with no UI attached, and the notifications panel opens on the live row that carries it — the
 * same hand-off a send makes. Success and failure land on that row. The stash clears on decline,
 * success, or a claim that may have been sent, so only an unresolved claim re-prompts; a mount that
 * finds its claim already running shows nothing, because the row owns it. Either flavor can instead burn to Ethereum: that runs as
 * a withdrawal, whose stored record carries its own live row.
 */

/** Fragments with a claim in flight. Module-level so a claim outlives the mount that started it. */
const running = new Set<string>()

/** Test seam. */
export function resetRunningClaimsForTests(): void {
  running.clear()
}

/** Resolves to the claim tx hash. */
async function runClaim(
  deps: SponsoredPaylinkDeps,
  fragment: string,
  link: PaymentLink,
  onStage: (stage: ClaimStage) => void,
  operationId: string,
): Promise<string> {
  try {
    await refuseClaimedLink(fragment)
    let zkProof
    if (link.flavor === "email") {
      zkProof = await obtainEmailClaimProof(
        deps.account.getAddress(),
        { paylinkType: DEFAULT_CONTRACTS.paylinkEmail, email: link.email, commitment: link.commitment },
        onStage,
      )
    }
    const txHash = await claimSponsoredLink(deps, fragment, onStage, zkProof, operationId)
    clearClaimStash(fragment)
    return txHash
  } catch (e) {
    // A claim that may have been sent is never replayed from the stash.
    if (e instanceof SubmittedTxError) clearClaimStash(fragment)
    if (!(e instanceof EmailMismatchError) && !(e instanceof ClaimAlreadySentError)) {
      console.error("paylink claim failed", e)
      fireEvent("action_failed", { action: "paylink:claim", code: failureCode(e) })
    }
    throw e
  } finally {
    running.delete(fragment)
  }
}

function claimFailureMessage(e: unknown): string {
  if (isPaylinkWindowRevert(e)) return PAYLINK_NOT_CLAIMABLE_YET_MESSAGE
  return e instanceof Error ? e.message : "Something went wrong"
}

export function useClaimLinkFlow(fragment: string | null, onDone: () => void): ClaimLinkFlow {
  const { obsidionWallet, rollupAddress } = useAztecContext()
  const { contractService } = useContractServiceContext()
  const claimDeps = usePaylinkDeps()
  const chainNow = usePolledChainSeconds(obsidionWallet?.node)

  // Claim-funnel top for the Home handoff surface — /link redirects signed-in visitors here
  // without emitting. Once per fragment, as soon as the network identity (part of the join key)
  // is known; waits on nothing else.
  const openedFragment = useRef<string>(undefined)
  useEffect(() => {
    if (!fragment || !rollupAddress || openedFragment.current === fragment) return
    openedFragment.current = fragment
    emitLinkOpened(rollupAddress, fragment)
  }, [fragment, rollupAddress])

  const [link, setLink] = useState<PaymentLink | null>(null)
  const [claiming, setClaiming] = useState(false)
  const [beat, setBeat] = useState<ClaimBeat>()
  const [l1Open, setL1Open] = useState(false)
  // The fragment this mount is showing; a claim whose fragment no longer matches is obsolete.
  const shown = useRef<string | null>(null)
  // The claim on the sheet. The hand-off marks it at once, before the closed prompt commits.
  const attempt = useRef<{ handedOff: boolean }>(undefined)

  useEffect(() => {
    shown.current = fragment
    setClaiming(false)
    setBeat(undefined)
    setL1Open(false)
    if (!fragment) {
      setLink(null)
      return
    }
    try {
      setLink(decodeLink(fragment))
    } catch {
      // A fragment that doesn't decode has nothing to prompt for.
      setLink(null)
      clearClaimStash(fragment)
      onDone()
      return
    }
    // Already claiming: nothing to prompt for — the notification row owns it.
    if (running.has(fragment)) {
      setLink(null)
      onDone()
      return
    }
    return () => {
      shown.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fragment])

  // The passkey ceremony is the last beat the claim needs the user for, so the sheet leaves as soon
  // as it ends and the panel opens on the live row.
  useEffect(() => {
    if (!claiming) return
    const onSigning = () => setBeat("signing")
    const handOff = () => {
      if (attempt.current) attempt.current.handedOff = true
      openNotificationsPanel()
      onDone()
    }
    const onSigned = (e: { failed?: boolean }) => !e.failed && handOff()
    provingProgress.on("signing-start", onSigning)
    provingProgress.on("signing-end", onSigned)
    return () => {
      provingProgress.off("signing-start", onSigning)
      provingProgress.off("signing-end", onSigned)
    }
  }, [claiming, onDone])

  // The account, when unlocked, lets `sync_note` run under a real scope so `claimableFrom` is
  // read reliably; before that the placeholder sender serves. The token service names the
  // contract whose Transfer event carries the creator's memo — without it the memo read fails.
  const account = claimDeps?.account
  const tokenService = claimDeps?.tokenService
  const statusDeps: ViewLinkDeps | undefined = useMemo(
    () =>
      obsidionWallet && contractService
        ? { wallet: obsidionWallet, contractService, account, tokenService }
        : undefined,
    [obsidionWallet, contractService, account, tokenService],
  )

  // Grace window: the claim's timestamp check runs at inclusion, so offer nothing the chain would
  // reject. Unknown timing fails open — the contract still gates, and the revert has its own copy.
  const claimableInSec =
    link && isPaylinkNotYetClaimable(link.claimableFrom, chainNow)
      ? link.claimableFrom! - chainNow!
      : undefined

  useEffect(() => {
    if (!statusDeps || !fragment) return
    return watchLink(statusDeps, fragment, setLink, (e) =>
      showReportableError(e, "paylink:status", {
        message: `Could not check the link's status: ${e instanceof Error ? e.message : String(e)}`,
      }),
    )
  }, [statusDeps, fragment])

  const claim = () => {
    if (!fragment || !link || running.has(fragment) || claimableInSec != null) return
    if (!claimDeps) {
      showReportableError(
        new Error("The wallet is still loading — try again in a moment"),
        "paylink:claim",
      )
      return
    }
    const owned = fragment
    const thisAttempt = { handedOff: false }
    attempt.current = thisAttempt
    const live = () => shown.current === owned && !thisAttempt.handedOff
    const operationId = nextOperationId("paylink-claim")
    // The hand-off means the rest of the claim outlives this mount; every branch below has to
    // reach the user through the notification row, not component state.
    const progress = trackClaimProgress(
      link.amount ? `$${link.amount} via paylink` : "Paylink claim",
      operationId,
    )
    running.add(owned)
    setClaiming(true)
    setBeat(undefined)
    const onStage = (s: ClaimStage) => {
      progress.stage(s)
      // Proving and submitting start before the passkey prompt; the sheet keeps its last beat.
      if (live() && s !== "proving" && s !== "submitting") setBeat(s)
    }
    runClaim(claimDeps, owned, link, onStage, operationId).then(
      (txHash) => {
        progress.done(txHash)
        // Fallback exit for a claim that never signs (an already-authorized session).
        if (!live()) return
        openNotificationsPanel()
        onDone()
      },
      (e: unknown) => {
        if (isFlowCancelled(e)) {
          if (!live()) {
            progress.cancelled()
            return
          }
          progress.cancel()
          setClaiming(false)
          return
        }
        if (e instanceof SubmittedTxError) {
          progress.unconfirmed(e.txHash)
          if (!live()) return
          showErrorModal({ ...UNCONFIRMED_NOTICE, context: "paylink:claim" })
          openNotificationsPanel()
          onDone()
          return
        }
        if (e instanceof ClaimAlreadySentError) {
          progress.cancel()
          if (!live()) return
          clearClaimStash(owned)
          showErrorModal({
            title: "Claim already sent",
            message: e.message,
            context: "paylink:claim",
          })
          onDone()
          return
        }
        progress.fail(claimFailureMessage(e))
        // Failed before the hand-off: the reopened prompt is the retry.
        if (!live()) return
        setClaiming(false)
        if (e instanceof EmailMismatchError) {
          showErrorModal({ title: "Email mismatch", message: e.message, context: "paylink:claim" })
        } else if (isPaylinkWindowRevert(e)) {
          showErrorModal({
            title: "Not claimable yet",
            message: PAYLINK_NOT_CLAIMABLE_YET_MESSAGE,
            context: "paylink:claim",
          })
        }
      },
    )
  }

  // Registered in `running` like an ordinary claim, so a remount mid-burn shows nothing instead of
  // offering Accept again. The withdrawal record's own live row reports the burn; the stash clears
  // only once it mined.
  const claimToL1 = (
    { recipient, screener, walletName, receiveAsset, quote, zkProof, swap }: ClaimToL1Choice,
    onStage: (stage: WithdrawStage) => void,
  ): Promise<void> => {
    if (!fragment || !link || running.has(fragment)) return Promise.resolve()
    if (link.status !== "unclaimed" || claimableInSec != null) {
      return Promise.reject(new Error("This link is not currently claimable"))
    }
    if (!claimDeps) {
      return Promise.reject(new Error("The wallet is still loading — try again in a moment"))
    }
    const owned = fragment
    running.add(owned)
    return claimLinkToL1(
      claimDeps,
      owned,
      recipient,
      screener,
      onStage,
      walletName,
      receiveAsset,
      quote,
      zkProof,
      swap,
    )
      .then(() => clearClaimStash(owned))
      .finally(() => running.delete(owned))
  }

  const claimWithApple = () => {
    showErrorModal({
      title: "Not available yet",
      message: "Claiming with Apple is coming soon — use Google for now.",
      context: "paylink:claim",
    })
  }

  const dismiss = () => {
    if (fragment) clearClaimStash(fragment)
    onDone()
  }

  const modal =
    !fragment || !link ? null : l1Open ? (
      <ClaimToL1Modal
        link={link}
        ready={!!claimDeps}
        onClose={() => setL1Open(false)}
        // At the passkey the prompt closes; the burn runs on under its notification row.
        onHandOff={onDone}
        onConfirm={claimToL1}
        planSwap={(recipient, receiveAsset, quote, amount) =>
          claimDeps
            ? planLinkClaimSwap(claimDeps, amount, recipient, receiveAsset, quote)
            : Promise.reject(new Error("The wallet is still loading — try again in a moment"))
        }
      />
    ) : claiming ? (
      <ClaimProvingModal beat={beat} />
    ) : (
      <ClaimLinkModal
        link={link}
        claimableInSec={claimableInSec}
        onClose={dismiss}
        onClaim={claim}
        onClaimApple={claimWithApple}
        onClaimToL1={() => setL1Open(true)}
      />
    )

  return { modal }
}
