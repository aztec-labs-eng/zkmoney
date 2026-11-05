import { useState } from "react"
import { WalletError, useResource, useStore } from "@obsidion/front-core"
import type { WithdrawalRecord } from "@obsidion/front-core"
import { selectMoveState } from "@obsidion/front-core/moves"
import type { MoveRecord } from "@obsidion/front-core/moves"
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
import { productOf } from "../moveProduct"
import { moveHolding, needsRecovery, moveUsd } from "../moveView"
import { recoverMove } from "../movesSession"
import copy from "./MoveDetailSheet.copy"
import styles from "./MoveDetailSheet.module.css"

/**
 * One move, in the words of the product that shows its holding: where it stands, what it moved,
 * and its transactions.
 */
export function MoveDetailSheet({
  move,
  burn,
  onRecover,
  onClose,
}: {
  move: MoveRecord
  burn?: WithdrawalRecord
  /** Resolves false where recovery is not available. */
  onRecover: () => Promise<boolean>
  onClose: () => void
}) {
  const config = getConfig()
  const session = useSession()
  const now = useStore(wallClock)
  const values = { yield: useStore(session.yieldValues), spot: useStore(session.spotValues) }
  const holding = moveHolding(values, move)
  const product = productOf(session.moveProducts, holding?.kind)
  const [unavailable, setUnavailable] = useState(false)
  const state = selectMoveState(move, burn, now)
  const into = move.direction === "in"
  const from = into ? copy.main : product.copy.account
  const to = into ? product.copy.account : copy.main
  const moved = moveUsd(move, holding?.figure)
  const status: { label: string; badge: StatusBadgeStyle } =
    state.kind === "failed"
      ? { label: copy.statusLabel.failed, badge: "failed" }
      : needsRecovery(state)
      ? { label: copy.statusLabel.needsRecovery, badge: "failed" }
      : state.kind === "done"
      ? { label: copy.statusLabel.done, badge: "awaitingClaim" }
      : { label: product.copy.moving[move.direction], badge: "pending" }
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
          <b>{holding?.name ?? copy.unnamed}</b>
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
              (err: unknown) => showReportableError(err, `${product.flow}:recover`),
            )
          }
        />
      )}
    </Modal>
  )
}

/** The sheet of the move `id`, read from the session's stores; none until the move is loaded. */
export function MoveDetail({ id, onClose }: { id: string; onClose: () => void }) {
  const session = useSession()
  const move = useStore(session.moveStore.list, (l) => l.records.find((m) => m.id === id))
  const burn = useStore(session.withdrawals.list, (l) => l.records.find((r) => r.localId === id))
  const service = useResource(session.movesService)
  if (!move) return null
  const recover = async () => {
    if (!service) return false
    try {
      await recoverMove(service, move)
      return true
    } catch (err) {
      if (err instanceof WalletError && err.code === "move.recoveryUnavailable") return false
      throw err
    }
  }
  return <MoveDetailSheet move={move} burn={burn} onRecover={recover} onClose={onClose} />
}
