import { useState } from "react"
import { isAddress } from "viem"
import type { Address } from "viem"
import { useResource, useStore } from "@obsidion/front-core"
import type { WithdrawalRecord } from "@obsidion/front-core"
import { selectMoveState } from "@obsidion/front-core/moves"
import type { MoveRecord, MovesService } from "@obsidion/front-core/moves"
import { GradientText, Icon, PrimaryGradientButton, Spinner, TextField } from "@obsidion/web-ds"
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
import { ScreeningNotice, useScreenedAddress } from "../../../ui/screening"
import { isDesktopL1SubmitActive } from "../../../platform/desktopBridge"
import { TabLine } from "../../operations/TabLine"
import { productOf } from "../moveProduct"
import { moveHolding, needsRecovery, moveUsd } from "../moveView"
import copy from "./MoveDetailSheet.copy"
import styles from "./MoveDetailSheet.module.css"

/**
 * One move, in the words of the product that shows its holding: where it stands, what it moved,
 * and its transactions.
 */
export function MoveDetailSheet({
  move,
  burn,
  onClose,
}: {
  move: MoveRecord
  burn?: WithdrawalRecord
  onClose: () => void
}) {
  const config = getConfig()
  const session = useSession()
  const service = useResource(session.movesService)
  const now = useStore(wallClock)
  const values = { yield: useStore(session.yieldValues), spot: useStore(session.spotValues) }
  const holding = moveHolding(values, move)
  const product = productOf(session.moveProducts, holding?.kind)
  const state = selectMoveState(move, burn, now)
  const into = move.direction === "in"
  const from = into ? copy.main : product.copy.account
  const to = into ? product.copy.account : copy.main
  const moved = moveUsd(move, holding?.figure)
  const recoverable = needsRecovery(state) && !!service?.recoverable(move)
  const status: { label: string; badge: StatusBadgeStyle } =
    state.kind === "failed"
      ? { label: copy.statusLabel.failed, badge: "failed" }
      : state.kind === "recovered"
      ? { label: copy.statusLabel.recovered, badge: "cancelled" }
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
  const fee = move.quote ? move.amount - move.quote.routed : 0n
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
        {move.l1?.recoveryTx && (
          <DepositHashFact
            label={copy.recoveryTx}
            hash={move.l1.recoveryTx}
            url={l1TxUrl(move.l1.recoveryTx)}
          />
        )}
        {move.recoveredTo && (
          <DepositFact label={copy.recoveredTo}>
            <b>{move.recoveredTo}</b>
          </DepositFact>
        )}
      </div>
      {delay && <p className={`ww-sheet__note ${styles.check}`}>{delay}</p>}
      {needsRecovery(state) && !recoverable && (
        <p className="ww-sheet__note">{copy.recoveryUnavailable}</p>
      )}
      {recoverable && service && <RecoverForm move={move} service={service} />}
      <TabLine operationId={burn?.operationId} />
    </Modal>
  )
}

/** Sends the move's funds back to an address the user names, through the connected L1 wallet. */
function RecoverForm({ move, service }: { move: MoveRecord; service: MovesService }) {
  const [typed, setTyped] = useState("")
  const [working, setWorking] = useState(false)
  const target = isAddress(typed) ? (typed as Address) : null
  // Screened like a withdrawal's recipient: the address is paid on L1.
  const { verdict, cleared, rescreen } = useScreenedAddress(target, "withdraw")
  if (isDesktopL1SubmitActive()) return <p className="ww-sheet__note">{copy.recoverDesktop}</p>
  const submit = async (to: Address) => {
    setWorking(true)
    try {
      await service.recover(move.featureId, move.id, to)
    } catch (e) {
      showReportableError(e, "move:recover", { title: copy.recover.failed })
    } finally {
      setWorking(false)
    }
  }
  return (
    <div className={styles.recover}>
      <p className="ww-sheet__note">{copy.recover.note}</p>
      <TextField
        label={copy.recover.addressLabel}
        placeholder={copy.recover.addressPlaceholder}
        value={typed}
        onChange={setTyped}
        disabled={working}
        error={typed && !target ? copy.recover.invalidAddress : undefined}
      />
      {target && !cleared && (
        <ScreeningNotice
          verdict={verdict}
          checkingCopy={copy.recover.checking}
          blockedFallback={copy.recover.blocked}
          errorCopy={copy.recover.checkFailed}
          onRetry={rescreen}
        />
      )}
      {working ? (
        <p className={styles.working}>
          <Spinner size={20} />
          <span>{copy.recover.working}</span>
        </p>
      ) : (
        <PrimaryGradientButton
          title={copy.recover.button}
          isDisabled={!target || !cleared}
          onClick={() => void (target && submit(target))}
        />
      )}
    </div>
  )
}

/** The sheet of the move `id`, read from the session's stores; none until the move is loaded. */
export function MoveDetail({ id, onClose }: { id: string; onClose: () => void }) {
  const session = useSession()
  const move = useStore(session.moveStore.list, (l) => l.records.find((m) => m.id === id))
  const burn = useStore(session.withdrawals.list, (l) => l.records.find((r) => r.localId === id))
  if (!move) return null
  return <MoveDetailSheet move={move} burn={burn} onClose={onClose} />
}
