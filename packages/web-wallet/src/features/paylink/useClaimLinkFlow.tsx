import { useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import {
  isPaylinkWindowRevert,
  useAztecContext,
  useContractServiceContext,
} from "@obsidion/front-core"
import { ActivityListRow, Toast } from "@obsidion/web-ds"
import { decodePaylinkInline, EmailMismatchError } from "@obsidion/sdk"
import { showErrorModal, showReportableError } from "../../errors/errorModal"
import { failureCode, fireEvent } from "../../lib/analytics"
import { usePolledChainSeconds } from "./chainTime"
import { ClaimLinkModal, ClaimProvingModal, type ClaimStage } from "./ClaimLinkModal"
import { ClaimToL1Modal, type ClaimToL1Choice } from "./ClaimToL1Modal"
import type { WithdrawStage } from "../withdraw/withdrawGateway"
import { isPaylinkNotYetClaimable, PAYLINK_NOT_CLAIMABLE_YET_MESSAGE } from "./claimWindow"
import { clearClaimStash } from "./claimStash"
import { obtainEmailClaimProof } from "./emailClaim"
import { watchLink } from "./linkStatus"
import {
  claimLinkToL1,
  claimSponsoredLink,
  decodeLink,
  emitLinkOpened,
  type SponsoredPaylinkDeps,
  type ViewLinkDeps,
} from "./sponsoredPaylink"
import type { PaymentLink } from "./types"
import { usePaylinkDeps } from "./usePaylinkDeps"

export interface ClaimLinkFlow {
  /** The claim prompt or the proving sheet, when one is on screen. */
  modal: ReactNode
  /** Rail status: proving in the background, landed, or failed. */
  toast: ReactNode
  /** Synthetic feed row for the in-flight claim; the real transaction row replaces it on landing. */
  pendingRow: { ts: number; node: ReactNode } | null
}

/**
 * Claim lifecycle for an inbound paylink (ULT-671 pages 6–7). The prompt modal hands off to the
 * proving sheet; when the long proving stage starts the sheet collapses to a rail toast ("Open"
 * re-expands it) and a pending feed row. Success and failure also surface as rail toasts. The
 * stash clears on decline or success, so only an unresolved claim re-prompts. A claim keeps
 * running after the prompt's fragment changes or Home unmounts; a mount that shows the same
 * fragment attaches to it (collapsed, with its stage) instead of offering a second Accept.
 */

interface RunningClaim {
  promise: Promise<void>
  startedTs: number
  stage?: ClaimStage
  listeners: Set<(stage: ClaimStage) => void>
  /** The escrow burns to Ethereum: the toast and pending row read as a withdrawal. */
  toL1?: boolean
}

/** Claims in flight, by fragment. Module-level so they outlive the mount that started them. */
const running = new Map<string, RunningClaim>()

/** Test seam. */
export function resetRunningClaimsForTests(): void {
  running.clear()
}

async function runClaim(
  deps: SponsoredPaylinkDeps,
  fragment: string,
  link: PaymentLink,
  onStage: (stage: ClaimStage) => void,
): Promise<void> {
  try {
    let zkProof
    if (link.flavor === "email") {
      const params = decodePaylinkInline(fragment)
      zkProof = await obtainEmailClaimProof(
        deps.account.getAddress(),
        { ...params, email: params.email ?? link.email },
        onStage,
      )
    }
    await claimSponsoredLink(deps, fragment, onStage, zkProof)
    clearClaimStash(fragment)
  } catch (e) {
    if (!(e instanceof EmailMismatchError)) {
      console.error("paylink claim failed", e)
      fireEvent("action_failed", { action: "paylink:claim", code: failureCode(e) })
    }
    throw e
  } finally {
    running.delete(fragment)
  }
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
  const [phase, setPhase] = useState<"view" | "claiming" | "done">("view")
  const [stage, setStage] = useState<ClaimStage>()
  const [expanded, setExpanded] = useState(true)
  const [failed, setFailed] = useState(false)
  const [startedTs, setStartedTs] = useState(0)
  const [l1Open, setL1Open] = useState(false)
  const [toL1, setToL1] = useState(false)
  const autoCollapsed = useRef(false)
  // The fragment this mount is showing; a claim whose fragment no longer matches is obsolete.
  const shown = useRef<string | null>(null)

  // Collapse once when the long stage starts; a later manual Open stays open.
  const advance = (s: ClaimStage) => {
    setStage(s)
    if (!autoCollapsed.current && (s === "proving" || s === "proving-jwt")) {
      autoCollapsed.current = true
      setExpanded(false)
    }
  }

  // Mirror a claim onto this mount until it settles. A fresh claim opens the proving sheet; an
  // attach after a remount lands collapsed on the rail toast.
  const follow = (owned: string, claim: RunningClaim, fresh: boolean) => {
    const live = () => shown.current === owned
    setPhase("claiming")
    setStage(claim.stage)
    setExpanded(fresh)
    setFailed(false)
    autoCollapsed.current = !fresh
    setStartedTs(claim.startedTs)
    setToL1(!!claim.toL1)
    const onStage = (s: ClaimStage) => live() && advance(s)
    claim.listeners.add(onStage)
    claim.promise
      .then(
        () => {
          if (!live()) return
          setPhase("done")
          setExpanded(false)
        },
        (e: unknown) => {
          if (!live()) return
          setPhase("view")
          setExpanded(true)
          if (e instanceof EmailMismatchError) {
            showErrorModal({
              title: "Email mismatch",
              message: e.message,
              context: "paylink:claim",
            })
          } else if (isPaylinkWindowRevert(e)) {
            showErrorModal({
              title: "Not claimable yet",
              message: PAYLINK_NOT_CLAIMABLE_YET_MESSAGE,
              context: "paylink:claim",
            })
          } else {
            // The rail toast is the failure surface; the reopened prompt is the retry.
            setFailed(true)
          }
        },
      )
      .finally(() => claim.listeners.delete(onStage))
  }

  useEffect(() => {
    shown.current = fragment
    setPhase("view")
    setStage(undefined)
    setExpanded(true)
    setFailed(false)
    setL1Open(false)
    setToL1(false)
    autoCollapsed.current = false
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
    const claim = running.get(fragment)
    if (claim) follow(fragment, claim, false)
    return () => {
      shown.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fragment])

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
    // Subscribe before the run starts so no stage fires into an empty listener set.
    let start!: () => void
    const entry: RunningClaim = {
      promise: new Promise<void>((r) => (start = r)).then(() =>
        runClaim(claimDeps, owned, link, (s) => {
          entry.stage = s
          entry.listeners.forEach((l) => l(s))
        }),
      ),
      startedTs: Date.now(),
      listeners: new Set(),
    }
    running.set(owned, entry)
    follow(owned, entry, true)
    start()
  }

  // Registered in `running` like an ordinary claim, so a remount mid-prove re-attaches to the
  // collapsed toast instead of offering Accept again. The stash clears only once the burn mined.
  const claimToL1 = (
    { recipient, screener, walletName, zkProof }: ClaimToL1Choice,
    onStage: (stage: WithdrawStage) => void,
  ): Promise<void> => {
    if (!fragment || !link) return Promise.resolve()
    if (link.status !== "unclaimed" || claimableInSec != null) {
      return Promise.reject(new Error("This link is not currently claimable"))
    }
    const live = running.get(fragment)
    if (live) return live.promise
    if (!claimDeps) {
      return Promise.reject(new Error("The wallet is still loading — try again in a moment"))
    }
    const owned = fragment
    const entry: RunningClaim = {
      promise: claimLinkToL1(
        claimDeps,
        owned,
        recipient,
        screener,
        (s) => {
          onStage(s)
          entry.stage = s
          entry.listeners.forEach((l) => l(s))
        },
        walletName,
        zkProof,
      )
        .then(() => clearClaimStash(owned))
        .finally(() => running.delete(owned)),
      startedTs: Date.now(),
      listeners: new Set(),
      toL1: true,
    }
    running.set(owned, entry)
    follow(owned, entry, true)
    return entry.promise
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
        // At the passkey the modal gives way to the collapsed rail toast; the burn runs on.
        onHandOff={() => {
          setL1Open(false)
          autoCollapsed.current = true
          setExpanded(false)
        }}
        onConfirm={claimToL1}
      />
    ) : phase === "claiming" && expanded ? (
      <ClaimProvingModal stage={stage} onCancel={() => setExpanded(false)} />
    ) : phase === "view" && expanded ? (
      <ClaimLinkModal
        link={link}
        claimableInSec={claimableInSec}
        onClose={dismiss}
        onClaim={claim}
        onClaimApple={claimWithApple}
        onClaimToL1={() => setL1Open(true)}
      />
    ) : null

  const toast =
    phase === "claiming" && !expanded ? (
      <Toast
        className="ww-claim-toast"
        kind="progress"
        message={toL1 ? "Withdrawing to Ethereum..." : "Preparing..."}
        actionLabel="Open"
        onAction={() => setExpanded(true)}
      />
    ) : phase === "done" ? (
      <Toast
        className="ww-claim-toast"
        kind="success"
        message={
          toL1 ? "Withdrawal started — track it in notifications." : "All set, receiving now."
        }
        onDismiss={onDone}
      />
    ) : failed && fragment ? (
      <Toast
        className="ww-claim-toast"
        kind="error"
        message="Something went wrong!"
        onDismiss={() => setFailed(false)}
      />
    ) : null

  const pendingRow =
    phase === "claiming" && link
      ? {
          ts: startedTs,
          node: (
            <ActivityListRow
              key="claim-pending"
              counterparty={toL1 ? "Paylink → Ethereum" : "Receiving via paylink"}
              timestamp="Preparing..."
              amount={`+$${link.amount}`}
              avatarIcon="clock"
            />
          ),
        }
      : null

  return { modal, toast, pendingRow }
}
