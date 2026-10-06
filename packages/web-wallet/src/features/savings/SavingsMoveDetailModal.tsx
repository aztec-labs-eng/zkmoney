import { formatUnits } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import {
  claimCheckCopy,
  claimRefusalMessage,
  savingsMoveLabel,
  savingsValue,
  shortHex,
  type SavingsMoveEta,
  type SavingsMoveRecord,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import { GradientText, Icon, PrimaryGradientButton, type StatusBadgeStyle } from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { l2TxUrl } from "../../lib/explorer"
import { l1AddressUrl, l1TxUrl, whenLabel } from "../../ui/detailRows"
import { rowTimestamp, shortAddr, tokenAmount, usdAtomic } from "../../ui/format"
import { Modal } from "../../ui/Modal"
import { DepositFact } from "../../ui/screens/DepositFact"
import { DepositHashFact } from "../../ui/screens/DepositHashFact"
import { DepositStatusValue } from "../../ui/screens/DepositStatusValue"
import { TabLine } from "../operations/TabLine"
import { savingsMoveFigure, savingsMoveStatus } from "./SavingsMoveRow"
import { savingsEtaCopy } from "./savingsMoveTiming"

/** The sheet's status: the row's one state, or the done state once the deposit is claimed. */
function moveStatus(
  move: SavingsMoveRecord,
  burn?: WithdrawalRecord,
): { label: string; badge: StatusBadgeStyle } {
  const status = savingsMoveStatus(move, burn)
  if (status === "Failed") return { label: "Failed", badge: "failed" }
  if (status === undefined) return { label: "Credited", badge: "awaitingClaim" }
  return { label: savingsMoveLabel(move.direction), badge: "pending" }
}

/**
 * Why a failed burn failed, for the sheet: a drop by the network (the tracker or the reorg monitor
 * read the burn as dropped) or a local error before or at sending, with the error's first line and
 * when it was recorded.
 */
export function burnFailureNote(burn: WithdrawalRecord): string | undefined {
  if (burn.phase !== "failed") return undefined
  const dropped =
    burn.droppedBurn === true ||
    burn.burnDroppedAt !== undefined ||
    /dropped/i.test(burn.error ?? "")
  const at = burn.endTime ?? burn.burnDroppedAt ?? burn.phaseEnteredAt ?? burn.startTime
  const reason = burn.error
    ? shortHex(claimRefusalMessage(burn.error))
    : dropped
    ? "the network dropped the transaction"
    : "no reason recorded"
  return `${dropped ? "Dropped by the network" : "Failed"} ${rowTimestamp(at)}: ${reason}`
}

/** A move between Main and Savings: its legs, figures and status, with its burn and escrow as links. */
export function SavingsMoveDetailModal({
  move,
  burn,
  sharePrice,
  eta,
  onCheckAgain,
  onClose,
}: {
  move: SavingsMoveRecord
  /** The burn's withdrawal record, for its leg and its transactions. */
  burn?: WithdrawalRecord
  /** The vault's share price; prices the shares a move into Savings lands. */
  sharePrice?: bigint
  /** How long the move still takes, while it is in flight. */
  eta?: SavingsMoveEta
  onCheckAgain?: () => void
  onClose: () => void
}) {
  const config = getConfig()
  const into = move.direction === "in"
  const from = into ? "Main" : "Savings"
  const to = into ? "Savings" : "Main"
  const status = moveStatus(move, burn)
  const value = move.value ? usdAtomic(BigInt(move.value)) : undefined
  const net = move.net ? usdAtomic(BigInt(move.net)) : undefined
  const fee = move.value && move.net ? usdAtomic(BigInt(move.value) - BigInt(move.net)) : undefined
  // What the source gave up, in dollars: the quote's value, else the shares at the vault's price.
  const moved = savingsMoveFigure(move, into ? "main" : "savings", sharePrice)
  // What the destination gets, in dollars: the deposit at the vault's price once found, the quote's estimate before.
  const received = move.deposit
    ? into
      ? sharePrice === undefined
        ? undefined
        : usdAtomic(savingsValue(BigInt(move.deposit.amount), sharePrice))
      : usdAtomic(BigInt(move.deposit.amount))
    : undefined
  const shares =
    into && move.deposit
      ? `${tokenAmount(formatUnits(BigInt(move.deposit.amount), DEFAULT_DECIMALS))} sUSDS`
      : undefined
  const escrowUrl = l1AddressUrl(move.escrow)
  // Once the burn is out, what remains is the settle pass: its last check and a way to run it now.
  const crediting = status.badge === "pending" && burn?.phase === "done"
  return (
    <Modal
      variant="create"
      label="Move details"
      className="ww-sheet ww-sheet--detail"
      onClose={onClose}
    >
      <span className="ww-deposit__connect-icon ww-sheet__icon">
        <Icon name="earn" size={32} color="#fff" />
      </span>
      <div className="ww-sheet__title">
        <GradientText size={32} weight={700}>
          {moved === undefined ? "—" : usdAtomic(moved)}
        </GradientText>
        <small>
          {from} → {to} · {whenLabel(move.endTime ?? move.startTime)}
        </small>
      </div>

      <div className="ww-sheet__facts">
        <DepositFact label="Status">
          <DepositStatusValue {...status} />
        </DepositFact>
        {eta && status.badge === "pending" && (
          <DepositFact label="Time">
            <b>{savingsEtaCopy(eta)}</b>
          </DepositFact>
        )}
        <DepositFact label="From">
          <b>{from}</b>
        </DepositFact>
        <DepositFact label="To">
          <b>{to}</b>
        </DepositFact>
        {value && (
          <DepositFact label="Amount moved">
            <b>{value}</b>
          </DepositFact>
        )}
        {fee && (
          <DepositFact label="Move fee">
            <b>-{fee}</b>
          </DepositFact>
        )}
        <hr className="ww-divider" />
        <DepositFact label={move.deposit?.claimed ? `${to} received` : `${to} receives`}>
          <b>{received ?? (net ? `≈ ${net}` : "--")}</b>
        </DepositFact>
        {shares && (
          <DepositFact label="Shares">
            <b>{shares}</b>
          </DepositFact>
        )}
        {burn?.l2TxHash && (
          <DepositHashFact
            label="Aztec tx"
            hash={burn.l2TxHash}
            url={l2TxUrl(config.network, config.nodeUrl, burn.l2TxHash)}
          />
        )}
        {burn?.finalizeTxHash && (
          <DepositHashFact
            label="Release tx"
            hash={burn.finalizeTxHash}
            url={l1TxUrl(burn.finalizeTxHash)}
          />
        )}
        <DepositFact label="Escrow">
          {escrowUrl ? (
            <a href={escrowUrl} target="_blank" rel="noreferrer">
              {shortAddr(move.escrow)} <Icon name="share-box" size={16} />
            </a>
          ) : (
            <b>{shortAddr(move.escrow)}</b>
          )}
        </DepositFact>
      </div>

      {crediting && move.lastCheck && (
        <p className="ww-sheet__note ww-sheet__note--check">
          Last check {rowTimestamp(move.lastCheck.at)}: {claimCheckCopy(move.lastCheck.message)}
        </p>
      )}
      {burn && status.badge === "failed" && (
        <p className="ww-sheet__note ww-sheet__note--check">{burnFailureNote(burn)}</p>
      )}
      <TabLine operationId={burn?.operationId} />
      {crediting && onCheckAgain && (
        <PrimaryGradientButton title="Check again" onClick={onCheckAgain} />
      )}
    </Modal>
  )
}
