/**
 * Deposit detail — the SIPA-deposit counterpart of the activity TxDetail modal: hero amount and
 * phase badge over the amounts, times, addresses and transaction hashes the record carries. The exit
 * it offers is the row's own, handed back so the exit sheet keeps one owner.
 */
import { useEffect, useState } from "react"
import { formatUnits, type Address } from "viem"
import {
  depositAmounts,
  type SIPADepositPhase,
  type SIPADepositRecord,
} from "@obsidion/front-core"
import { readFundingTransfers } from "@obsidion/sdk"
import { tokenDecimalsForNetwork } from "@obsidion/core/constants"
import {
  ConfirmationSheetDetailRow,
  PrimaryGradientButton,
  StatusBadge,
  TopNavIconButton,
  type StatusBadgeStyle,
} from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { l2TxUrl } from "../../lib/explorer"
import { unsweepableCopy } from "../../features/deposit/unsweepableCopy"
import { l1PublicClient } from "../../config/oxideTuple"
import { AddressRow, CopyableValue, DetectingRow, HashRow, l1TxUrl, whenLabel } from "../detailRows"
import { depositAttribution, neverCreditsL2 } from "./activityView"

/**
 * What the sender actually put at the SIPA, from the token's Transfer logs. A registration sweep
 * routes its fee to the registry outside the bridge, so the record's gross (net + bridge fee)
 * under-counts it — the transfers are the truth the breakdown reconciles against.
 */
function useFundedTotal(enabled: boolean, token?: Address, sipa?: string): bigint | undefined {
  const [total, setTotal] = useState<bigint>()
  useEffect(() => {
    if (!enabled || !token || !sipa) return
    let live = true
    readFundingTransfers(l1PublicClient(getConfig()), token, sipa as Address)
      .then((transfers) => {
        if (live) setTotal(transfers.reduce((sum, t) => sum + t.amount, 0n))
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [enabled, token, sipa])
  return total
}

/** Phase wording follows mobile's bridge subline. */
const PHASE_STATUS: Record<SIPADepositPhase, { label: string; badge: StatusBadgeStyle }> = {
  resolved: { label: "Awaiting funds", badge: "pending" },
  funding: { label: "Waiting for L1 confirmation", badge: "pending" },
  funded: { label: "Detecting funds", badge: "pending" },
  broadcast: { label: "Detecting funds", badge: "pending" },
  sweeping: { label: "Sweeping into Aztec", badge: "pending" },
  pendingClaim: { label: "Claiming on Aztec", badge: "pending" },
  claimed: { label: "Complete", badge: "awaitingClaim" },
  recovered: { label: "Recovered", badge: "cancelled" },
  recoverable: { label: "Needs recovery", badge: "failed" },
  failed: { label: "Failed", badge: "failed" },
}

/**
 * The sync loop sets `sweeping` from "balance present, no sweep event found" alone, so without a
 * sweep hash no transaction is known to be in flight.
 */
export function depositStatus(record: SIPADepositRecord): {
  label: string
  badge: StatusBadgeStyle
} {
  const status = PHASE_STATUS[record.phase]
  return record.phase === "sweeping" && !record.sweepTxHash
    ? { ...status, label: "Waiting to be swept" }
    : status
}

export function DepositDetailModal({
  record,
  registrationTag,
  amount,
  exit,
  onClose,
}: {
  record: SIPADepositRecord
  /** Set when this SIPA registered a name: the detail keeps the registration identity. */
  registrationTag?: string
  /** Headline figure, as the feed row shows it. */
  amount: string
  /** The exit the row offers, if any. */
  exit?: { title: string; onStart: () => void }
  onClose: () => void
}) {
  const config = getConfig()
  const amounts = depositAmounts(record)
  const status = depositStatus(record)
  const { funder, fundingTxHash } = depositAttribution(record)
  const fundedTotal = useFundedTotal(
    registrationTag !== undefined,
    record.tokenAddress,
    record.sipaAddress,
  )
  const decimals = tokenDecimalsForNetwork(config.network)
  // The registration fee is whatever the sender put in beyond what the bridge accounted for.
  const registrationFee =
    fundedTotal !== undefined && fundedTotal > amounts.grossAtomic
      ? fundedTotal - amounts.grossAtomic
      : undefined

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
            {registrationTag ? "Registration deposit" : "Deposit"}
          </span>
          <TopNavIconButton icon="x" ariaLabel="Close" onClick={onClose} />
        </div>

        <div style={{ textAlign: "center", padding: "16px 0 20px" }}>
          <div style={{ fontSize: 36, fontWeight: 700 }}>{amount}</div>
          <div style={{ marginTop: 10, display: "flex", justifyContent: "center" }}>
            <StatusBadge label={status.label} badgeStyle={status.badge} />
          </div>
        </div>

        {registrationTag && (
          <ConfirmationSheetDetailRow label="Name" value={`${registrationTag}.zk.money`} />
        )}
        <ConfirmationSheetDetailRow label="Started" value={whenLabel(record.startTime)} />
        {record.endTime && (
          <ConfirmationSheetDetailRow label="Completed" value={whenLabel(record.endTime)} />
        )}
        {/* Only where the hero is the net figure. A deposit that never credits L2 heroes its gross
            and was never charged a fee, so the breakdown would restate the hero and name a charge
            that never happened; a recoverable one's note names what does bar it instead. */}
        {!neverCreditsL2(record.phase) && amounts.feeKnown && amounts.netAtomic > 0n && (
          <>
            <ConfirmationSheetDetailRow
              label="Deposited"
              value={`${
                fundedTotal !== undefined && fundedTotal > 0n
                  ? formatUnits(fundedTotal, decimals)
                  : amounts.grossDisplay
              } ${record.tokenSymbol}`}
            />
            {registrationFee !== undefined && (
              <ConfirmationSheetDetailRow
                label="Registration fee"
                value={`${formatUnits(registrationFee, decimals)} ${record.tokenSymbol}`}
              />
            )}
            <ConfirmationSheetDetailRow
              label="Deposit fee"
              value={`${amounts.feeDisplay} ${record.tokenSymbol}`}
            />
          </>
        )}
        <ConfirmationSheetDetailRow
          label="Deposit address"
          value={<CopyableValue text={record.sipaAddress} />}
        />
        {/* Where the funds came from is the pair the deposit is identified by, so both rows stand
            whether or not the funding transfer has been read yet. */}
        {funder ? <AddressRow label="Funder" address={funder} /> : <DetectingRow label="Funder" />}
        {fundingTxHash ? (
          <HashRow label="Funding transaction" hash={fundingTxHash} url={l1TxUrl(fundingTxHash)} />
        ) : (
          <DetectingRow label="Funding transaction" />
        )}
        {record.sweepTxHash && (
          <HashRow
            label="Sweep transaction"
            hash={record.sweepTxHash}
            url={l1TxUrl(record.sweepTxHash)}
          />
        )}
        {record.recoveryTxHash && (
          <HashRow
            label="Recovery transaction"
            hash={record.recoveryTxHash}
            url={l1TxUrl(record.recoveryTxHash)}
          />
        )}
        {record.claimTxHash && (
          <HashRow
            label="Claim transaction"
            hash={record.claimTxHash}
            url={l2TxUrl(config.network, config.nodeUrl, record.claimTxHash)}
          />
        )}

        {record.phase === "recoverable" && (
          <p
            style={{
              color: "var(--text-secondary)",
              fontSize: 13,
              lineHeight: 1.5,
              margin: "16px 0 0",
            }}
          >
            {unsweepableCopy(record)}
          </p>
        )}
        {exit && (
          <div style={{ marginTop: 16 }}>
            <PrimaryGradientButton title={exit.title} onClick={exit.onStart} />
          </div>
        )}
      </div>
    </div>
  )
}
