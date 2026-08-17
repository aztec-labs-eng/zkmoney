/**
 * Withdrawal detail — while the L2→L1 exit is in flight the sheet shows the
 * phase ladder the tracker is walking (front-core's `WITHDRAWAL_STEPS`, the same
 * table mobile's tx-detail renders), so a pending withdrawal reads as "proven,
 * finalizing on L1" rather than a flat "Finalizing". Terminal rows drop the
 * ladder and show the burn / release transactions.
 */
import {
  WITHDRAWAL_STEPS,
  isWithdrawalDelayed,
  truncateMiddle,
  withdrawalStepIndex,
  type WithdrawalRecord,
  canonicalTokenSymbol,
} from "@obsidion/front-core"
import { ConfirmationSheetDetailRow, StatusBadge, TopNavIconButton } from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { l2TxUrl } from "../../lib/explorer"
import { rowTimestamp, shortAddr } from "../format"
import { StageProgress } from "../StageProgress"

function hashRow(value: string | undefined, href: string | null) {
  if (!value) return "Pending"
  const label = truncateMiddle(value, 12)
  if (!href) return label
  return (
    <a href={href} target="_blank" rel="noreferrer" style={{ color: "var(--text-primary)" }}>
      {label}
    </a>
  )
}

export function WithdrawalDetailModal({
  record,
  onClose,
  onCheckAgain,
}: {
  record: WithdrawalRecord
  onClose: () => void
  onCheckAgain: (l2TxHash: string) => void
}) {
  const config = getConfig()
  const pending = record.phase !== "done" && record.phase !== "failed"
  const delayed = pending && isWithdrawalDelayed(record)
  // viem's chain metadata is the L1 explorer source; local anvil carries none.
  const l1Explorer = config.l1Chain.blockExplorers?.default.url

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

        <div style={{ textAlign: "center", padding: "16px 0 20px" }}>
          <div style={{ fontSize: 36, fontWeight: 700 }}>
            {`-${record.amount} ${canonicalTokenSymbol(record.tokenSymbol)}`}
          </div>
          <div style={{ marginTop: 10, display: "flex", justifyContent: "center" }}>
            <StatusBadge
              label={record.phase === "failed" ? "Failed" : pending ? "Pending" : "Completed"}
              badgeStyle={
                record.phase === "failed" ? "failed" : pending ? "pending" : "awaitingClaim"
              }
            />
          </div>
        </div>

        {pending && (
          <div style={{ marginBottom: 16 }}>
            <StageProgress
              stages={WITHDRAWAL_STEPS.map((step) => ({ key: step.phase, label: step.label }))}
              activeKey={WITHDRAWAL_STEPS[withdrawalStepIndex(record.phase)]?.phase}
            />
            {delayed && (
              <div
                style={{
                  marginTop: 10,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 12,
                  fontSize: 13,
                  color: "var(--text-secondary)",
                }}
              >
                <span>Taking longer than usual — the burn stays finalizable.</span>
                {record.l2TxHash && (
                  <button
                    type="button"
                    className="zkm-btn-reset zkm-pressable"
                    style={{ color: "var(--text-primary)", textDecoration: "underline" }}
                    onClick={() => onCheckAgain(record.l2TxHash!)}
                  >
                    Check again
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        <ConfirmationSheetDetailRow
          label="Date"
          value={rowTimestamp(record.endTime ?? record.startTime)}
        />
        <ConfirmationSheetDetailRow
          label="To"
          value={record.recipientAlias ?? shortAddr(record.recipient)}
        />
        <ConfirmationSheetDetailRow
          label="Burn transaction"
          value={hashRow(
            record.l2TxHash,
            record.l2TxHash ? l2TxUrl(config.network, config.nodeUrl, record.l2TxHash) : null,
          )}
        />
        <ConfirmationSheetDetailRow
          label="Release transaction"
          value={hashRow(
            record.l1TxHash,
            l1Explorer && record.l1TxHash ? `${l1Explorer}/tx/${record.l1TxHash}` : null,
          )}
        />
        {record.phase === "failed" && record.error && (
          <ConfirmationSheetDetailRow label="Reason" value={record.error} />
        )}
      </div>
    </div>
  )
}
