import { useState } from "react"
import { WalletError, savingsMoveLabel, useResource, useStore } from "@obsidion/front-core"
import type { WithdrawalRecord } from "@obsidion/front-core"
import type { PositionMoveRecord } from "@obsidion/front-core/positions"
import { GradientText, Icon, PrimaryGradientButton } from "@obsidion/web-ds"
import type { StatusBadgeStyle } from "@obsidion/web-ds"
import { getConfig } from "../../../config/env"
import { showReportableError } from "../../../errors/errorModal"
import { l2TxUrl } from "../../../lib/explorer"
import { fmt } from "../../../lib/fmt"
import { wallClock } from "../../../lib/clock"
import { useSession } from "../../../session/session"
import { l1TxUrl, whenLabel } from "../../../ui/detailRows"
import { usdAtomicFloor } from "../../../ui/format"
import { Modal } from "../../../ui/Modal"
import { DepositFact } from "../../../ui/screens/DepositFact"
import { DepositHashFact } from "../../../ui/screens/DepositHashFact"
import { DepositStatusValue } from "../../../ui/screens/DepositStatusValue"
import { TabLine } from "../../operations/TabLine"
import {
  movePosition,
  needsRecovery,
  positionMoveState,
  positionMoveUsd,
} from "../positionMoveView"
import { recoverPositionMove } from "../positionsSession"
import copy from "./PositionMoveDetailSheet.copy"
import styles from "./PositionMoveDetailSheet.module.css"

/** One vault move: where it stands, what it moved, and its transactions. */
export function PositionMoveDetailSheet({
  move,
  burn,
  onRecover,
  onClose,
}: {
  move: PositionMoveRecord
  burn?: WithdrawalRecord
  /** Resolves false where recovery is not available. */
  onRecover: () => Promise<boolean>
  onClose: () => void
}) {
  const config = getConfig()
  const now = useStore(wallClock)
  const position = movePosition(useStore(useSession().positionHoldings), move)
  const [unavailable, setUnavailable] = useState(false)
  const state = positionMoveState(move, burn, now)
  const into = move.direction === "in"
  const from = into ? copy.main : copy.savings
  const to = into ? copy.savings : copy.main
  const moved = positionMoveUsd(move, position?.figure)
  const status: { label: string; badge: StatusBadgeStyle } =
    state.kind === "failed"
      ? { label: copy.statusLabel.failed, badge: "failed" }
      : needsRecovery(state)
      ? { label: copy.statusLabel.needsRecovery, badge: "failed" }
      : state.kind === "done"
      ? { label: copy.statusLabel.done, badge: "awaitingClaim" }
      : { label: savingsMoveLabel(move.direction), badge: "pending" }
  const delay =
    state.kind === "delayed" && !state.dropped
      ? state.reason === "illiquidVault"
        ? copy.illiquid
        : state.reason === "vaultFull"
        ? copy.vaultFull
        : undefined
      : undefined
  const fee = move.quote ? move.quote.amount - move.quote.routed : 0n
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
          <DepositStatusValue {...status} />
        </DepositFact>
        {move.endTime !== undefined && state.kind === "done" && (
          <DepositFact label={copy.completed}>
            <b>{whenLabel(move.endTime)}</b>
          </DepositFact>
        )}
        <DepositFact label={copy.position}>
          <b>{position?.name ?? copy.unnamed}</b>
        </DepositFact>
        <DepositFact label={copy.from}>
          <b>{from}</b>
        </DepositFact>
        <DepositFact label={copy.to}>
          <b>{to}</b>
        </DepositFact>
        {into && moved !== undefined && (
          <DepositFact label={copy.amountMoved}>
            <b>{usdAtomicFloor(moved)}</b>
          </DepositFact>
        )}
        {into && fee > 0n && (
          <DepositFact label={copy.fee}>
            <b>{fmt(copy.feeValue, { fee: usdAtomicFloor(fee) })}</b>
          </DepositFact>
        )}
        {burn?.l2TxHash && (
          <DepositHashFact
            label={copy.aztecTx}
            hash={burn.l2TxHash}
            url={l2TxUrl(config.network, config.nodeUrl, burn.l2TxHash)}
          />
        )}
        {move.l1?.releaseTx && (
          <DepositHashFact
            label={copy.releaseTx}
            hash={move.l1.releaseTx}
            url={l1TxUrl(move.l1.releaseTx)}
          />
        )}
        {move.l1?.depositTx && move.l1.depositTx !== move.l1.releaseTx && (
          <DepositHashFact
            label={copy.depositTx}
            hash={move.l1.depositTx}
            url={l1TxUrl(move.l1.depositTx)}
          />
        )}
      </div>
      {delay && <p className={`ww-sheet__note ${styles.check}`}>{delay}</p>}
      {unavailable && <p className="ww-sheet__note">{copy.recoveryUnavailable}</p>}
      <TabLine operationId={burn?.operationId} />
      {needsRecovery(state) && !unavailable && (
        <PrimaryGradientButton
          title={copy.recover}
          onClick={() =>
            void onRecover().then(
              (ok) => setUnavailable(!ok),
              (err: unknown) => showReportableError(err, "savings:recover"),
            )
          }
        />
      )}
    </Modal>
  )
}

/** The sheet of the move `id`, read from the session's stores; none until the move is loaded. */
export function PositionMoveDetail({ id, onClose }: { id: string; onClose: () => void }) {
  const session = useSession()
  const move = useStore(session.positionMoves.list, (l) => l.records.find((m) => m.id === id))
  const burn = useStore(session.withdrawals.list, (l) => l.records.find((r) => r.localId === id))
  const service = useResource(session.positionsService)
  if (!move) return null
  const recover = async () => {
    if (!service) return false
    try {
      await recoverPositionMove(service, move)
      return true
    } catch (err) {
      if (err instanceof WalletError && err.code === "position.recoveryUnavailable") return false
      throw err
    }
  }
  return <PositionMoveDetailSheet move={move} burn={burn} onRecover={recover} onClose={onClose} />
}
