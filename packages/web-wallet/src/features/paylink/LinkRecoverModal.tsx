import { Modal } from "../../ui/Modal"
/**
 * Confirm sheet for the two creator-side link recoveries (`creatorLinkActions.ts`): cancel an
 * unclaimed link inside its refund window, or reclaim one whose claim window has closed. Nothing to choose — the
 * row fixed the amount and the destination is the creator's own balance — so this is copy, three
 * facts, and a button.
 *
 * A claim that lands first spends the escrow's nullifier and makes the submit revert; that revert is
 * the one mapped to friendly copy, everything else stays reportable.
 */
import { useState } from "react"
import {
  isPaylinkAlreadySpentRevert,
  isPaylinkWindowRevert,
  PAYLINK_ALREADY_SPENT_MESSAGE,
  TxInFlightError,
} from "@obsidion/front-core"
import {
  ConfirmationSheetDetailRow,
  DoubleCheckIcon,
  PrimaryGradientButton,
  Spinner,
  TopNavIconButton,
} from "@obsidion/web-ds"
import { showErrorModal, showReportableError } from "../../errors/errorModal"
import { failureCode, fireEvent } from "../../lib/analytics"
import { whenLabel } from "../../ui/detailRows"
import { useUserFlowActive } from "../provingGate"
import { PAYLINK_WINDOW_MESSAGE } from "./claimWindow"
import type { CreatorLinkAction } from "./creatorLinkActions"
import { recoverSponsoredLink, type SponsoredPaylinkDeps } from "./sponsoredPaylink"
import type { CreateStage } from "./types"

const STAGE_LABEL: Record<CreateStage, string> = {
  building: "Reconstructing the link",
  proving: "Proving, this can take a minute",
  submitting: "Submitting to the network",
}

const ALREADY_SPENT_TITLE = "Already claimed"

const COPY: Record<
  CreatorLinkAction,
  {
    title: string
    doneTitle: string
    sentTitle: string
    explainer: string
    cta: string
    windowLabel: string
  }
> = {
  reclaim: {
    title: "Reclaim these funds",
    doneTitle: "Funds reclaimed",
    sentTitle: "Reclaim sent",
    explainer:
      "The claim window on this link has closed and nobody claimed it. Reclaim it and the funds come back to your balance. If a claim landed in the final moments, this fails harmlessly and those funds stay with whoever claimed them.",
    cta: "Reclaim funds",
    windowLabel: "Claim window closed",
  },
  cancel: {
    title: "Cancel this link",
    doneTitle: "Link cancelled",
    sentTitle: "Cancellation sent",
    explainer:
      "Nobody has claimed this link yet. Cancel it and the funds come back to your balance. If a claim lands first, this fails harmlessly and those funds stay with whoever claimed them.",
    cta: "Cancel link",
    windowLabel: "Cancellable until",
  },
}

const ACTION_TAG: Record<CreatorLinkAction, string> = {
  reclaim: "paylink:reclaim",
  cancel: "paylink:cancel",
}

export function LinkRecoverModal({
  action,
  deps,
  fragment,
  amount,
  createdMs,
  untilClaimableSec,
  refundableUntilSec,
  onClose,
}: {
  action: CreatorLinkAction
  /** Undefined until the wallet finishes loading; submitting then refuses before anything moves. */
  deps: SponsoredPaylinkDeps | undefined
  fragment: string
  /** Display amount with its symbol, e.g. "30 DAI". */
  amount: string
  createdMs: number
  untilClaimableSec?: number
  refundableUntilSec?: number
  onClose: () => void
}) {
  const copy = COPY[action]
  const busy = useUserFlowActive()
  const windowSec = action === "cancel" ? refundableUntilSec : untilClaimableSec
  const [phase, setPhase] = useState<"form" | "working" | "done" | "sent">("form")
  const [stage, setStage] = useState<CreateStage>()

  const submit = async () => {
    if (!deps) {
      showReportableError(
        new Error("The wallet is still loading. Try again in a moment."),
        ACTION_TAG[action],
      )
      return
    }
    setPhase("working")
    setStage(undefined)
    try {
      await recoverSponsoredLink(deps, fragment, setStage)
      setPhase("done")
    } catch (e) {
      // At the node already: back to the form is an invitation to send it twice.
      if (e instanceof TxInFlightError) {
        setPhase("sent")
        return
      }
      setPhase("form")
      fireEvent("action_failed", { action: ACTION_TAG[action], code: failureCode(e) })
      if (isPaylinkAlreadySpentRevert(e)) {
        showErrorModal({
          title: ALREADY_SPENT_TITLE,
          message: PAYLINK_ALREADY_SPENT_MESSAGE,
          context: ACTION_TAG[action],
        })
      } else if (isPaylinkWindowRevert(e)) {
        showErrorModal({
          title: "Window closed",
          message: PAYLINK_WINDOW_MESSAGE,
          context: ACTION_TAG[action],
        })
      } else {
        showReportableError(e, ACTION_TAG[action])
      }
    }
  }

  return (
    <Modal variant="bare" label="Recover payment" onClose={phase === "working" ? undefined : onClose}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          marginBottom: 12,
        }}
      >
        <span className="zkm-type-title-sm" style={{ color: "var(--text-primary)" }}>
          {phase === "done" ? copy.doneTitle : phase === "sent" ? copy.sentTitle : copy.title}
        </span>
        {phase !== "working" && <TopNavIconButton icon="x" ariaLabel="Close" onClick={onClose} />}
      </div>

      {phase === "form" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <p style={{ color: "var(--text-secondary)", fontSize: 13, lineHeight: 1.5, margin: 0 }}>
            {copy.explainer}
          </p>
          <div>
            <ConfirmationSheetDetailRow label="Amount" value={amount} />
            <ConfirmationSheetDetailRow label="Link created" value={whenLabel(createdMs)} />
            {windowSec != null && (
              <ConfirmationSheetDetailRow
                label={copy.windowLabel}
                value={whenLabel(windowSec * 1000)}
              />
            )}
          </div>
          <PrimaryGradientButton
            title={busy ? "Another transaction in progress…" : copy.cta}
            isDisabled={busy}
            onClick={() => void submit()}
          />
        </div>
      )}

      {phase === "working" && (
        <div style={{ padding: "24px 0", display: "flex", alignItems: "center", gap: 12 }}>
          <Spinner size={20} />
          <span style={{ fontSize: 15 }}>{stage ? STAGE_LABEL[stage] : "Preparing…"}</span>
        </div>
      )}

      {phase === "sent" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <p style={{ color: "var(--text-secondary)", fontSize: 14, lineHeight: 1.45, margin: 0 }}>
            {`${amount} is on its way back. Activity shows it once the network confirms — don't send it again.`}
          </p>
          <PrimaryGradientButton title="Done" onClick={onClose} />
        </div>
      )}

      {phase === "done" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <div style={{ textAlign: "center", padding: "16px 0 0" }}>
            <DoubleCheckIcon size={40} />
            <p
              style={{
                color: "var(--text-secondary)",
                fontSize: 14,
                lineHeight: 1.45,
                margin: "12px 0 0",
              }}
            >
              {`${amount} is back in your balance.`}
            </p>
          </div>
          <PrimaryGradientButton title="Done" onClick={onClose} />
        </div>
      )}
    </Modal>
  )
}
