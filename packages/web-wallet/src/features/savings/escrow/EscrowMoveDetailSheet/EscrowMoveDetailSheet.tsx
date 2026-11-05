import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import {
  REORGED_ERROR,
  claimCheckCopy,
  savingsMoveExitOffer,
  savingsMoveLabel,
  savingsMoveOfWithdrawal,
  shortHex,
  useResource,
  useStore,
} from "@obsidion/front-core"
import type { SavingsDirection, SavingsMoveRecord, WithdrawalRecord } from "@obsidion/front-core"
import { GradientText, Icon, PrimaryGradientButton } from "@obsidion/web-ds"
import type { StatusBadgeStyle } from "@obsidion/web-ds"
import { getConfig } from "../../../../config/env"
import { l2TxUrl } from "../../../../lib/explorer"
import { fmt } from "../../../../lib/fmt"
import { l1AddressUrl, l1TxUrl, whenLabel } from "../../../../ui/detailRows"
import { rowTimestamp, tokenAtomic, usdAtomic, usdAtomicFloor } from "../../../../ui/format"
import { Modal } from "../../../../ui/Modal"
import { DepositFact } from "../../../../ui/screens/DepositFact"
import { DepositHashFact } from "../../../../ui/screens/DepositHashFact"
import { DepositStatusValue } from "../../../../ui/screens/DepositStatusValue"
import { wallClock } from "../../../../lib/clock"
import { useSession } from "../../../../session/session"
import { TabLine } from "../../../operations/TabLine"
import { withdrawalFailureText } from "../../../withdraw/withdrawalFailure"
import escrowCopy from "../escrow.copy"
import {
  escrowMoveFigure,
  escrowMoveStatus,
  recoveredTo,
  useEscrowSharePrice,
} from "../escrowMoveView"
import copy from "./EscrowMoveDetailSheet.copy"
import styles from "./EscrowMoveDetailSheet.module.css"

/** The sheet's status: the row's one state, or the done state once the deposit is claimed. */
function moveStatus(
  move: SavingsMoveRecord,
  burn?: WithdrawalRecord,
): { label: string; badge: StatusBadgeStyle } {
  const status = escrowMoveStatus(move, burn)
  if (status === "Failed") return { label: copy.statusLabel.failed, badge: "failed" }
  if (status === "Recovered") return { label: copy.statusLabel.recovered, badge: "cancelled" }
  if (status === "Needs recovery") return { label: copy.statusLabel.stranded, badge: "failed" }
  if (status === undefined) return { label: copy.statusLabel.done, badge: "awaitingClaim" }
  return { label: savingsMoveLabel(move.direction), badge: "pending" }
}

/**
 * Why a failed burn failed: a reorg that took it back or a burn that never got sent, both leaving
 * the funds in `direction`'s source, else the error's first line, or a drop by the network.
 */
function burnFailureReason(
  burn: WithdrawalRecord,
  direction: SavingsDirection,
): string | undefined {
  if (burn.phase !== "failed") return undefined
  const kept = fmt(copy.kept, { source: direction === "in" ? copy.main : copy.savings })
  if (burn.droppedBurn) return fmt(copy.reason, { why: REORGED_ERROR, kept })
  const code = burn.failure?.code
  const dropped =
    burn.burnDroppedAt !== undefined ||
    code === "withdrawal.dropped" ||
    code === "withdrawal.reorged"
  if (!dropped && !burn.l2TxHash) {
    const why = code === "withdrawal.inactiveTab" ? copy.inactiveTab : copy.notSent
    return fmt(copy.reason, { why, kept })
  }
  const failure = withdrawalFailureText(burn)
  if (failure) return shortHex(failure)
  return dropped ? copy.dropped : undefined
}

/** A Sky escrow move: its legs, figures and status, with its burn and escrow as links. */
export function EscrowMoveDetailSheet({
  move,
  burn,
  onCheckAgain,
  exit,
  onClose,
}: {
  move: SavingsMoveRecord
  burn?: WithdrawalRecord
  onCheckAgain?: () => void
  /** The exit for a burn the relayer has not released, or an escrow nobody has run. */
  exit?: { title: string; onStart: () => void }
  onClose: () => void
}) {
  const config = getConfig()
  const sharePrice = useEscrowSharePrice()
  const into = move.direction === "in"
  const from = into ? copy.main : copy.savings
  const to = into ? copy.savings : copy.main
  const status = moveStatus(move, burn)
  const value = move.value ? usdAtomicFloor(BigInt(move.value)) : undefined
  const net = move.net ? usdAtomicFloor(BigInt(move.net)) : undefined
  const fee = move.value && move.net ? usdAtomic(BigInt(move.value) - BigInt(move.net)) : undefined
  const moved = escrowMoveFigure(move, into ? "main" : "savings", sharePrice)
  const landed = move.deposit
    ? escrowMoveFigure(move, into ? "savings" : "main", sharePrice)
    : undefined
  const shares =
    into && move.deposit
      ? tokenAtomic(BigInt(move.deposit.amount), DEFAULT_DECIMALS, copy.sharesSymbol)
      : undefined
  // Once the burn is out, what remains is the settle pass: its last check and a way to run it now.
  const crediting = status.badge === "pending" && burn?.phase === "done"
  const stranded = escrowMoveStatus(move, burn) === "Needs recovery"
  const recovered = recoveredTo(move)
  const received =
    landed === undefined
      ? net
        ? fmt(copy.estimate, { amount: net })
        : copy.noFigure
      : usdAtomicFloor(landed)
  return (
    <Modal
      variant="create"
      label={copy.label}
      className="ww-sheet ww-sheet--detail"
      onClose={onClose}
    >
      <span className="ww-deposit__connect-icon ww-sheet__icon">
        <Icon name="earn" size={32} color="#fff" />
      </span>
      <div className="ww-sheet__title">
        <GradientText size={32} weight={700}>
          {moved === undefined ? copy.unknownAmount : usdAtomicFloor(moved)}
        </GradientText>
        <small>{fmt(copy.title, { from, to, when: whenLabel(move.startTime) })}</small>
      </div>

      <div className="ww-sheet__facts">
        <DepositFact label={copy.status}>
          <DepositStatusValue
            {...status}
            reason={
              burn && status.badge === "failed"
                ? burnFailureReason(burn, move.direction)
                : undefined
            }
          />
        </DepositFact>
        {move.deposit?.claimed && move.endTime !== undefined && (
          <DepositFact label={copy.completed}>
            <b>{whenLabel(move.endTime)}</b>
          </DepositFact>
        )}
        <DepositFact label={copy.position}>
          <b>{escrowCopy.name}</b>
        </DepositFact>
        <DepositFact label={copy.from}>
          <b>{from}</b>
        </DepositFact>
        <DepositFact label={copy.to}>
          <b>{to}</b>
        </DepositFact>
        {value && (
          <DepositFact label={copy.amountMoved}>
            <b>{value}</b>
          </DepositFact>
        )}
        {fee && (
          <DepositFact label={copy.fee}>
            <b>{fmt(copy.feeValue, { fee })}</b>
          </DepositFact>
        )}
        <hr className="ww-divider" />
        <DepositFact label={fmt(move.deposit?.claimed ? copy.received : copy.receives, { to })}>
          <b>{received}</b>
        </DepositFact>
        {shares && (
          <DepositFact label={copy.shares}>
            <b>{shares}</b>
          </DepositFact>
        )}
        {burn?.l2TxHash && (
          <DepositHashFact
            label={copy.aztecTx}
            hash={burn.l2TxHash}
            url={l2TxUrl(config.network, config.nodeUrl, burn.l2TxHash)}
          />
        )}
        {burn?.finalizeTxHash && (
          <DepositHashFact
            label={copy.releaseTx}
            hash={burn.finalizeTxHash}
            url={l1TxUrl(burn.finalizeTxHash)}
          />
        )}
        <DepositHashFact label={copy.escrow} hash={move.escrow} url={l1AddressUrl(move.escrow)} />
        {move.recovered?.txHashes[0] && (
          <DepositHashFact
            label={copy.recoveryTx}
            hash={move.recovered.txHashes[0]}
            url={l1TxUrl(move.recovered.txHashes[0])}
          />
        )}
      </div>
      {recovered && <p className="ww-sheet__note">{fmt(copy.recoveredNote, { recovered })}</p>}
      {stranded && <p className={`ww-sheet__note ${styles.check}`}>{copy.stranded}</p>}
      {crediting && move.lastCheck && (
        <p className={`ww-sheet__note ${styles.check}`}>
          {fmt(copy.lastCheck, {
            time: rowTimestamp(move.lastCheck.at),
            message: claimCheckCopy(move.lastCheck.message),
          })}
        </p>
      )}
      <TabLine operationId={burn?.operationId} />
      {crediting && onCheckAgain && (
        <PrimaryGradientButton title={copy.checkAgain} onClick={onCheckAgain} />
      )}
      {exit && <PrimaryGradientButton title={exit.title} onClick={exit.onStart} />}
    </Modal>
  )
}

/** What a stalled move's exit opens: its burn's finalize on the Savings bridge, or its escrow's run. */
export type EscrowExit =
  | { kind: "finalize"; burn: WithdrawalRecord }
  | { kind: "run"; move: SavingsMoveRecord; burn: WithdrawalRecord }

/**
 * The sheet of the escrow move whose burn is `id`: its record, else one rebuilt from the burn the
 * settle pass has not adopted yet.
 */
export function EscrowMoveDetail({
  id,
  onExit,
  onClose,
}: {
  id: string
  onExit: (exit: EscrowExit) => void
  onClose: () => void
}) {
  const session = useSession()
  const now = useStore(wallClock)
  const escrow = useResource(session.escrow)
  const burn = useStore(session.withdrawals.list, (l) => l.records.find((r) => r.localId === id))
  const stored = useStore(session.feed, (feed) =>
    feed.escrowMoves?.records.find((m) => m.withdrawalLocalId === id),
  )
  const rebuilt = burn && savingsMoveOfWithdrawal(burn)
  const move = stored ?? (rebuilt && burn ? { ...rebuilt, startTime: burn.startTime } : undefined)
  if (!move) return null
  const offer = burn && savingsMoveExitOffer(move, burn, now)
  return (
    <EscrowMoveDetailSheet
      move={move}
      burn={burn}
      onCheckAgain={
        escrow
          ? () => void escrow.settle().catch((err) => console.warn("[escrow] settle failed:", err))
          : undefined
      }
      exit={
        burn && offer
          ? {
              title: offer === "finalize" ? copy.finalize : copy.runMove,
              onStart: () =>
                onExit(
                  offer === "finalize" ? { kind: "finalize", burn } : { kind: "run", move, burn },
                ),
            }
          : undefined
      }
      onClose={onClose}
    />
  )
}
