/**
 * Deposit detail — the SIPA-deposit counterpart of the activity TxDetail modal: source wallet over
 * a facts card (amounts, deposit address, and every on-chain leg). The exit it offers is the row's
 * own, handed back so the exit sheet keeps one owner.
 */
import { depositAmounts, type SIPADepositPhase, type SIPADepositRecord } from "@obsidion/front-core"
import {
  GradientText,
  PrimaryGradientButton,
  TopNavIconButton,
  type StatusBadgeStyle,
} from "@obsidion/web-ds"
import walletLineIcon from "../../assets/deposit/wallet-line.svg"
import { getConfig } from "../../config/env"
import { unsweepableCopy } from "../../features/deposit/unsweepableCopy"
import { l2TxUrl } from "../../lib/explorer"
import { l1AddressUrl, l1TxUrl, whenLabel } from "../detailRows"
import { shortAddr, usdFigure } from "../format"
import { depositAttribution, depositHeadline } from "./activityView"
import { DepositFact } from "./DepositFact"
import { DepositHashFact } from "./DepositHashFact"
import { DepositStatusValue } from "./DepositStatusValue"

/** Sheet status follows the Figma activity tracker: Receiving / Completed / Canceled. */
const PHASE_STATUS: Record<SIPADepositPhase, { label: string; badge: StatusBadgeStyle }> = {
  resolved: { label: "Awaiting funds", badge: "pending" },
  funding: { label: "Waiting for L1 confirmation", badge: "pending" },
  funded: { label: "Detecting funds", badge: "pending" },
  broadcast: { label: "Detecting funds", badge: "pending" },
  sweeping: { label: "Sweeping into Aztec", badge: "pending" },
  pendingClaim: { label: "Claiming on Aztec", badge: "pending" },
  claimed: { label: "Completed", badge: "awaitingClaim" },
  recovered: { label: "Recovered", badge: "cancelled" },
  recoverable: { label: "Needs recovery", badge: "failed" },
  failed: { label: "Failed", badge: "failed" },
}

export function depositStatus(record: Pick<SIPADepositRecord, "phase">): {
  label: string
  badge: StatusBadgeStyle
} {
  return PHASE_STATUS[record.phase]
}

export function DepositDetailModal({
  record,
  exit,
  onClose,
}: {
  record: SIPADepositRecord
  /** The exit the row offers, if any. */
  exit?: { title: string; onStart: () => void }
  onClose: () => void
}) {
  const config = getConfig()
  const amounts = depositAmounts(record)
  const status = depositStatus(record)
  const { fundingTxHash } = depositAttribution(record)
  const { title, address } = depositHeadline(record)
  const amount = amounts.grossAtomic > 0n ? usdFigure(amounts.grossDisplay) : "--"
  const funderUrl = address ? l1AddressUrl(address) : undefined
  const sipaUrl = l1AddressUrl(record.sipaAddress)

  return (
    <div className="ww-modal-overlay" onClick={onClose}>
      <div
        className="ww-modal ww-modal--create ww-sheet ww-sheet--detail"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="ww-modal__close">
          <TopNavIconButton icon="x" ariaLabel="Close" onClick={onClose} />
        </div>
        <span className="ww-deposit__connect-icon ww-sheet__icon">
          <img src={walletLineIcon} alt="" width={32} height={29} />
        </span>
        <div className="ww-sheet__title">
          <GradientText size={24} weight={700}>
            {title}
          </GradientText>
          {address &&
            (funderUrl ? (
              <small>
                <a href={funderUrl} target="_blank" rel="noreferrer">
                  {shortAddr(address)}
                </a>
              </small>
            ) : (
              <small>{shortAddr(address)}</small>
            ))}
        </div>

        <div className="ww-sheet__facts">
          <DepositFact label="Type">
            <b>Deposit</b>
          </DepositFact>
          <DepositFact label="Amount">
            <b>{amount}</b>
          </DepositFact>
          {amounts.feeKnown && (
            <DepositFact label="Fee">
              <b>{usdFigure(amounts.feeDisplay)}</b>
            </DepositFact>
          )}
          <DepositHashFact label="Deposit address" hash={record.sipaAddress} url={sipaUrl} />
          {fundingTxHash ? (
            <DepositHashFact label="Tx Hash" hash={fundingTxHash} url={l1TxUrl(fundingTxHash)} />
          ) : (
            <DepositFact label="Tx Hash">
              <b>--</b>
            </DepositFact>
          )}
          {/* TODO: Keeping the send, deploy and sweep information in for now for testing. */}
          {record.sweepTxHash && (
            <DepositHashFact
              label="Sweep tx"
              hash={record.sweepTxHash}
              url={l1TxUrl(record.sweepTxHash)}
            />
          )}
          {record.recoveryTxHash && (
            <DepositHashFact
              label="Recovery tx"
              hash={record.recoveryTxHash}
              url={l1TxUrl(record.recoveryTxHash)}
            />
          )}
          {record.claimTxHash && (
            <DepositHashFact
              label="Claim tx"
              hash={record.claimTxHash}
              url={l2TxUrl(config.network, config.nodeUrl, record.claimTxHash)}
            />
          )}
          <DepositFact label="Date">
            <b>{record.endTime ? whenLabel(record.endTime) : "--"}</b>
          </DepositFact>
          <hr className="ww-divider" />
          {amounts.feeKnown && (
            <DepositFact label="Deposited amount">
              <b>{usdFigure(amounts.netDisplay)}</b>
            </DepositFact>
          )}
          <DepositFact label="Status">
            <DepositStatusValue {...status} />
          </DepositFact>
        </div>

        {record.phase === "recoverable" && (
          <p className="ww-sheet__note">{unsweepableCopy(record)}</p>
        )}
        {exit && <PrimaryGradientButton title={exit.title} onClick={exit.onStart} />}
      </div>
    </div>
  )
}
