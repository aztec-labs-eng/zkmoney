import { useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { useAztecContext, useContractServiceContext } from "@obsidion/front-core"
import { ActivityListRow, Toast } from "@obsidion/web-ds"
import { decodePaylinkInline, EmailMismatchError } from "@obsidion/sdk"
import { showErrorModal, showReportableError } from "../../errors/errorModal"
import { failureCode, fireEvent } from "../../lib/analytics"
import { ClaimLinkModal, ClaimProvingModal, type ClaimStage } from "./ClaimLinkModal"
import { clearClaimStash } from "./claimStash"
import { obtainEmailClaimProof } from "./emailClaim"
import { claimSponsoredLink, decodeLink, viewLink, type ViewLinkDeps } from "./sponsoredPaylink"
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
 * running after the prompt's fragment changes or Home unmounts; it then only clears its own
 * stash entry and leaves the screen alone.
 */
export function useClaimLinkFlow(fragment: string | null, onDone: () => void): ClaimLinkFlow {
  const { obsidionWallet } = useAztecContext()
  const { contractService } = useContractServiceContext()
  const claimDeps = usePaylinkDeps()

  const [link, setLink] = useState<PaymentLink | null>(null)
  const [phase, setPhase] = useState<"view" | "claiming" | "done">("view")
  const [stage, setStage] = useState<ClaimStage>()
  const [expanded, setExpanded] = useState(true)
  const [failed, setFailed] = useState(false)
  const [startedTs, setStartedTs] = useState(0)
  const autoCollapsed = useRef(false)
  // The fragment this mount is showing; a claim whose fragment no longer matches is obsolete.
  const shown = useRef<string | null>(null)
  const inFlight = useRef(new Set<string>())

  useEffect(() => {
    shown.current = fragment
    setPhase("view")
    setStage(undefined)
    setExpanded(true)
    setFailed(false)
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
    }
    return () => {
      shown.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fragment])

  const statusDeps: ViewLinkDeps | undefined = useMemo(
    () =>
      obsidionWallet && contractService ? { wallet: obsidionWallet, contractService } : undefined,
    [obsidionWallet, contractService],
  )

  useEffect(() => {
    if (!statusDeps || !fragment) return
    let cancelled = false
    viewLink(statusDeps, fragment)
      .then((l) => !cancelled && setLink(l))
      .catch((e: unknown) => {
        if (cancelled) return
        showReportableError(e, "paylink:status", {
          message: `Could not check the link's status: ${
            e instanceof Error ? e.message : String(e)
          }`,
        })
      })
    return () => {
      cancelled = true
    }
  }, [statusDeps, fragment])

  // Collapse once when the long stage starts; a later manual Open stays open.
  const advance = (s: ClaimStage) => {
    setStage(s)
    if (!autoCollapsed.current && (s === "proving" || s === "proving-jwt")) {
      autoCollapsed.current = true
      setExpanded(false)
    }
  }

  const claim = async () => {
    if (!fragment || !link || inFlight.current.has(fragment)) return
    if (!claimDeps) {
      showReportableError(
        new Error("The wallet is still loading — try again in a moment"),
        "paylink:claim",
      )
      return
    }
    const owned = fragment
    const live = () => shown.current === owned
    inFlight.current.add(owned)
    setPhase("claiming")
    setStage(undefined)
    setExpanded(true)
    setFailed(false)
    autoCollapsed.current = false
    setStartedTs(Date.now())
    try {
      let zkProof
      if (link.flavor === "email") {
        const params = decodePaylinkInline(owned)
        zkProof = await obtainEmailClaimProof(
          claimDeps.account.getAddress(),
          { ...params, email: params.email ?? link.email },
          (s) => live() && advance(s),
        )
      }
      await claimSponsoredLink(claimDeps, owned, (s) => live() && advance(s), zkProof)
      clearClaimStash(owned)
      if (!live()) return
      setPhase("done")
      setExpanded(false)
    } catch (e) {
      if (!(e instanceof EmailMismatchError)) {
        console.error("paylink claim failed", e)
        fireEvent("action_failed", { action: "paylink:claim", code: failureCode(e) })
      }
      if (!live()) return
      setPhase("view")
      setExpanded(true)
      if (e instanceof EmailMismatchError) {
        showErrorModal({ title: "Email mismatch", message: e.message, context: "paylink:claim" })
      } else {
        // The rail toast is the failure surface; the reopened prompt is the retry.
        setFailed(true)
      }
    } finally {
      inFlight.current.delete(owned)
    }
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
    !fragment || !link ? null : phase === "claiming" && expanded ? (
      <ClaimProvingModal stage={stage} onCancel={() => setExpanded(false)} />
    ) : phase === "view" && expanded ? (
      <ClaimLinkModal
        link={link}
        onClose={dismiss}
        onClaim={() => void claim()}
        onClaimApple={claimWithApple}
      />
    ) : null

  const toast =
    phase === "claiming" && !expanded ? (
      <Toast
        className="ww-claim-toast"
        kind="progress"
        message="Preparing..."
        actionLabel="Open"
        onAction={() => setExpanded(true)}
      />
    ) : phase === "done" ? (
      <Toast
        className="ww-claim-toast"
        kind="success"
        message="All set, receiving now."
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
              counterparty="Receiving via paylink"
              timestamp="Preparing..."
              amount={`+$${link.amount}`}
              avatarIcon="clock"
            />
          ),
        }
      : null

  return { modal, toast, pendingRow }
}
