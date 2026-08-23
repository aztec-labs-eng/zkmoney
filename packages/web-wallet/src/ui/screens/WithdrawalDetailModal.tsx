/**
 * Withdrawal detail — the L2→L1 counterpart of the deposit detail modal: hero amount and phase
 * badge over the times, the amount breakdown, the recipient and every leg of the transfer, each
 * linked to its explorer, closing on what the record is still waiting for (`waitingNote`).
 *
 * While the exit is in flight the sheet also walks the phase ladder the tracker is on
 * (`WITHDRAWAL_STEPS`, the same table mobile's tx-detail renders), so a pending withdrawal reads as
 * "proven, finalizing on L1" rather than a flat "Finalizing".
 *
 * The re-check and the manual finalize it offers are the row's own, handed back so one owner drives
 * the chain watcher and the exit handoff.
 */
import {
  truncateMiddle,
  withdrawalAmounts,
  WITHDRAWAL_STEPS,
  withdrawalStepIndex,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import {
  ConfirmationSheetDetailRow,
  PrimaryGradientButton,
  StatusBadge,
  TopNavIconButton,
  type StatusBadgeStyle,
} from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { l2TxUrl } from "../../lib/explorer"
import { waitingNote } from "../../features/withdraw/waitingNote"
import { HashRow, l1TxUrl, whenLabel } from "../detailRows"
import { StageProgress } from "../StageProgress"

/** Phase wording shared with the feed row, where a `done` withdrawal carries no status at all. */
export const WITHDRAWAL_PHASE_LABEL: Record<WithdrawalRecord["phase"], string | undefined> = {
  submitting: "Pending",
  l2_mined: "Finalizing",
  awaiting_proven: "Finalizing",
  finalizing_l1: "Finalizing",
  done: undefined,
  failed: "Failed",
}

function badgeStyleFor(phase: WithdrawalRecord["phase"]): StatusBadgeStyle {
  if (phase === "failed") return "failed"
  return phase === "done" ? "awaitingClaim" : "pending"
}

export function WithdrawalDetailModal({
  record,
  amount,
  onCheckAgain,
  onFinalize,
  notice,
  onClose,
}: {
  /** Full text of the notification that opened this detail. */
  notice?: string
  record: WithdrawalRecord
  /** Headline figure, as the feed row shows it. */
  amount: string
  /** The re-check the row offers, if any. */
  onCheckAgain?: () => void
  /** The manual-finalize exit the row offers, if any. */
  onFinalize?: () => void
  onClose: () => void
}) {
  const config = getConfig()
  const note = waitingNote(record)
  const pending = record.phase !== "done" && record.phase !== "failed"
  const amounts = withdrawalAmounts(record)
  // The hero already carries the burn amount, so the breakdown only accounts for where it goes. A
  // failed exit released nothing, so it names no recipient figure.
  const showBreakdown = amounts.tipKnown && amounts.netAtomic > 0n && record.phase !== "failed"

  return (
    <div className="ww-modal-overlay" onClick={onClose}>
      <div className="ww-modal" onClick={(e) => e.stopPropagation()}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            marginBottom: 8,
          }}
        >
          <span className="zkm-type-title-md" style={{ color: "var(--text-primary)" }}>
            Withdrawal
          </span>
          <TopNavIconButton icon="x" ariaLabel="Close" onClick={onClose} />
        </div>

        {notice && <p className="ww-txd__notice">{notice}</p>}

        <div style={{ textAlign: "center", padding: "16px 0 20px" }}>
          <div style={{ fontSize: 36, fontWeight: 700 }}>{amount}</div>
          <div style={{ marginTop: 10, display: "flex", justifyContent: "center" }}>
            <StatusBadge
              label={WITHDRAWAL_PHASE_LABEL[record.phase] ?? "Complete"}
              badgeStyle={badgeStyleFor(record.phase)}
            />
          </div>
        </div>

        {pending && (
          <div style={{ marginBottom: 16 }}>
            <StageProgress
              stages={WITHDRAWAL_STEPS.map((step) => ({ key: step.phase, label: step.label }))}
              activeKey={WITHDRAWAL_STEPS[withdrawalStepIndex(record.phase)]?.phase}
            />
          </div>
        )}

        <ConfirmationSheetDetailRow label="Started" value={whenLabel(record.startTime)} />
        {record.endTime && (
          <ConfirmationSheetDetailRow label="Completed" value={whenLabel(record.endTime)} />
        )}
        {showBreakdown && (
          <>
            <ConfirmationSheetDetailRow
              label="Withdrawal fee"
              value={`${amounts.tipDisplay} ${record.tokenSymbol}`}
            />
            <ConfirmationSheetDetailRow
              label="Recipient receives"
              value={`${amounts.netDisplay} ${record.tokenSymbol}`}
            />
          </>
        )}
        <ConfirmationSheetDetailRow
          label="Recipient"
          value={record.recipientAlias ?? truncateMiddle(record.recipient, 12)}
        />
        {record.l2TxHash && (
          <HashRow
            label="L2 transaction"
            hash={record.l2TxHash}
            url={l2TxUrl(config.network, config.nodeUrl, record.l2TxHash)}
          />
        )}
        {record.l1TxHash && (
          <HashRow label="L1 transaction" hash={record.l1TxHash} url={l1TxUrl(record.l1TxHash)} />
        )}
        {record.finalizeTxHash && (
          <HashRow
            label="Finalization"
            hash={record.finalizeTxHash}
            url={l1TxUrl(record.finalizeTxHash)}
          />
        )}

        {note && (
          <p
            style={{
              color: "var(--text-secondary)",
              fontSize: 13,
              lineHeight: 1.5,
              margin: "16px 0 0",
            }}
          >
            {note}
          </p>
        )}
        {(onCheckAgain || onFinalize) && (
          <div style={{ marginTop: 16, display: "flex", flexDirection: "column", gap: 8 }}>
            {onCheckAgain && (
              <PrimaryGradientButton
                title="Check again"
                buttonStyle={onFinalize ? "dark" : undefined}
                onClick={onCheckAgain}
              />
            )}
            {onFinalize && <PrimaryGradientButton title="Finalize manually" onClick={onFinalize} />}
          </div>
        )}
      </div>
    </div>
  )
}
