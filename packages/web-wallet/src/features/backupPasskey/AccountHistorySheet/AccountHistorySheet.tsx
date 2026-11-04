import { useEffect, useRef } from "react"
import {
  ConfirmationSheetDetailRow,
  GradientSpinner,
  GradientText,
  Icon,
  IconCircle,
  PrimaryGradientButton,
} from "@obsidion/web-ds"
import { bestEffort, useResource, useStore } from "@obsidion/front-core"
import {
  accountHistory,
  heldTotal,
  type AccountHistory,
  type CheckStatus,
} from "../../features/backupPasskey/accountHistory"
import { useBackupRotations } from "../../features/backupPasskey/backupRotationStore"
import { getPreviousAccountWatcher } from "../../features/backupPasskey/previousAccountWatcher"
import { useSession } from "../../session/session"
import { shortAddr, usdAtomicFloor } from "../format"
import { Modal } from "../Modal"
import { useHideBalances } from "../prefs"
import copy from "./AccountHistorySheet.copy"
import styles from "./AccountHistorySheet.module.css"

/** Account history as the session knows it now. */
export function useAccountHistory(): AccountHistory {
  const state = useStore(getPreviousAccountWatcher().state)
  const saved = useStore(useSession().savedPreviousAccount.address)
  return accountHistory(state, saved, useBackupRotations())
}

/**
 * Settings → Account history: each change that moved the account to a new address, with an
 * on-demand check for funds that reached the earlier one. Closing it stops a move before its next
 * prompt.
 */
export function AccountHistorySheet({ onClose }: { onClose: () => void }) {
  const history = useAccountHistory()
  const watcher = getPreviousAccountWatcher()
  const wallet = useResource(useSession().wallet)
  const [hideBal] = useHideBalances()
  const leave = useRef<AbortController | undefined>(undefined)
  useEffect(() => {
    const controller = new AbortController()
    leave.current = controller
    return () => controller.abort()
  }, [])
  const check = wallet ? () => void bestEffort("unknown", watcher.check(wallet)) : undefined
  const move = () => void bestEffort("unknown", watcher.move({ signal: leave.current?.signal }))
  const amount = (atomic: bigint) => (hideBal ? copy.hidden : usdAtomicFloor(atomic))
  const rotation = history.kind === "rotation"
  return (
    <Modal variant="create" label={copy.title} onClose={onClose} className="ww-feedback">
      <div className="ww-passkeys__head">
        <span className="ww-deposit__connect-icon">
          <Icon name={rotation ? "key" : "history-clock"} size={24} color="#fff" />
        </span>
        <GradientText gradient="title" size={24} weight={700} style={{ textAlign: "center" }}>
          {rotation ? copy.rotation : copy.title}
        </GradientText>
      </div>
      <div className={`ww-addresses ${styles.body}`} aria-live="polite">
        {rotation ? (
          <>
            <div className={`ww-contacts__group ${styles.rows}`}>
              <ConfirmationSheetDetailRow
                label={copy.earlier}
                value={<span className={styles.address}>{shortAddr(history.earlier)}</span>}
              />
            </div>
            <Status status={history.status} check={check} move={move} amount={amount} />
          </>
        ) : (
          <p className={`ww-sheet__note ${styles.note}`}>{copy.empty}</p>
        )}
      </div>
    </Modal>
  )
}

function Busy({ title }: { title: string }) {
  return (
    <div className={styles.status}>
      <GradientSpinner size={48} />
      <span className={styles.statusTitle}>{title}</span>
    </div>
  )
}

function Status({
  status,
  check,
  move,
  amount,
}: {
  status: CheckStatus
  check?: () => void
  move: () => void
  amount: (atomic: bigint) => string
}) {
  switch (status.kind) {
    case "unchecked":
      return (
        <>
          <p className={`ww-sheet__note ${styles.note}`}>{copy.hint}</p>
          <PrimaryGradientButton title={copy.check} isDisabled={!check} onClick={check} />
        </>
      )
    case "checking":
      return <Busy title={copy.checking} />
    case "incomplete":
      return (
        <>
          <div className={styles.status}>
            <Icon name="alert-circle" size={40} color="var(--accent-pink)" />
            <span className={styles.statusTitle}>{copy.incomplete}</span>
          </div>
          <PrimaryGradientButton
            buttonStyle="dark"
            title={copy.tryAgain}
            isDisabled={!check}
            onClick={check}
          />
        </>
      )
    case "unclaimed":
      return (
        <>
          <div className={styles.status}>
            <Icon name="alert-circle" size={40} color="var(--accent-pink)" />
            <span className={styles.statusTitle}>{copy.unclaimed}</span>
          </div>
          <p className={`ww-sheet__note ${styles.note}`}>{copy.unclaimedNote}</p>
          <PrimaryGradientButton
            buttonStyle="dark"
            title={copy.checkAgain}
            isDisabled={!check}
            onClick={check}
          />
        </>
      )
    case "empty":
      return (
        <>
          <div className={styles.status}>
            <IconCircle name="check-circle" size={56} glyphSize={26} />
            <GradientText gradient="title" size={20} weight={700}>
              {copy.nothing}
            </GradientText>
          </div>
          <PrimaryGradientButton
            buttonStyle="dark"
            title={copy.checkAgain}
            isDisabled={!check}
            onClick={check}
          />
        </>
      )
    case "moving":
      return <Busy title={copy.moving} />
    case "found": {
      const total = heldTotal(status.held)
      return (
        <>
          {total !== undefined && (
            <div className={styles.status}>
              <GradientText gradient="title" size={40} weight={700}>
                {amount(total)}
              </GradientText>
              <span className="ww-sheet__note">{copy.foundCaption}</span>
            </div>
          )}
          <div className={`ww-contacts__group ${styles.rows}`}>
            {status.held.map((holding) => (
              <ConfirmationSheetDetailRow
                key={holding.kind}
                label={holding.kind === "main" ? copy.main : copy.savings}
                value={
                  holding.kind === "main"
                    ? amount(holding.amount)
                    : holding.value === undefined
                    ? copy.unpriced
                    : amount(holding.value)
                }
              />
            ))}
          </div>
          {status.note && (
            <p className={`ww-sheet__note ${styles.note}`}>{copy.note[status.note]}</p>
          )}
          {status.action === "move" && (
            <>
              <PrimaryGradientButton title={copy.move} onClick={move} />
              <p className={`ww-sheet__note ${styles.note}`}>{copy.approve}</p>
            </>
          )}
          {status.action === "retry" && (
            <PrimaryGradientButton title={copy.tryAgain} onClick={move} />
          )}
          <PrimaryGradientButton
            buttonStyle="dark"
            title={copy.checkAgain}
            isDisabled={!check}
            onClick={check}
          />
        </>
      )
    }
  }
}
