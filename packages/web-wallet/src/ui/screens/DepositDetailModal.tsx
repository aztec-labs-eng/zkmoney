/**
 * SIPA deposit detail — funder address and the L1 funding tx as Etherscan links.
 */
import {
  canonicalTokenSymbol,
  depositAmounts,
  truncateMiddle,
  type SIPADepositRecord,
} from "@obsidion/front-core"
import { ConfirmationSheetDetailRow, StatusBadge, TopNavIconButton } from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { l1AddressUrl, l1TxUrl } from "../../lib/explorer"
import { rowTimestamp } from "../format"
import { depositAttribution } from "./activityView"

function explorerLink(href: string | null, value: string | undefined) {
  if (!value) return "Detecting…"
  const label = truncateMiddle(value, 12)
  if (!href) return label
  return (
    <a href={href} target="_blank" rel="noreferrer" style={{ color: "var(--text-primary)" }}>
      {label}
    </a>
  )
}

export function DepositDetailModal({
  record,
  onClose,
}: {
  record: SIPADepositRecord
  onClose: () => void
}) {
  const config = getConfig()
  const amounts = depositAmounts(record)
  const { funder, fundingTxHash } = depositAttribution(record)
  const pending = record.phase !== "claimed"
  const known = amounts.netAtomic > 0n
  const chainId = record.l1ChainId || config.l1ChainId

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
            Deposit
          </span>
          <TopNavIconButton icon="x" ariaLabel="Close" onClick={onClose} />
        </div>

        <div style={{ textAlign: "center", padding: "16px 0 20px" }}>
          <div style={{ fontSize: 36, fontWeight: 700 }}>
            {known
              ? `+${amounts.netDisplay} ${canonicalTokenSymbol(record.tokenSymbol)}`
              : "Detecting amount…"}
          </div>
          <div style={{ marginTop: 10, display: "flex", justifyContent: "center" }}>
            <StatusBadge
              label={pending ? "Pending" : "Completed"}
              badgeStyle={pending ? "pending" : "awaitingClaim"}
            />
          </div>
        </div>

        <ConfirmationSheetDetailRow
          label="Date"
          value={rowTimestamp(record.endTime ?? record.startTime)}
        />
        <ConfirmationSheetDetailRow
          label="Funder"
          value={explorerLink(funder ? l1AddressUrl(chainId, funder) : null, funder)}
        />
        <ConfirmationSheetDetailRow
          label="Funding transaction"
          value={explorerLink(
            fundingTxHash ? l1TxUrl(chainId, fundingTxHash) : null,
            fundingTxHash,
          )}
        />
      </div>
    </div>
  )
}
