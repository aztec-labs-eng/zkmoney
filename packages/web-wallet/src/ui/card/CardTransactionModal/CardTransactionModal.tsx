import {
  ConfirmationSheetDetailRow,
  GradientInitialAvatar,
  PrimaryGradientButton,
  SkeletonBlock,
  StatusPill,
  TopNavIconButton,
} from "@obsidion/web-ds"
import { useStore } from "@obsidion/front-core/react"
import type { Card, CardPage } from "@obsidion/front-core"
import { selectCardDetail } from "@obsidion/wallet-features/card/cardView"
import copy from "@obsidion/wallet-features/card/card.copy"
import { useSession } from "../../../session/session"
import { Modal } from "../../parts/Modal"
import styles from "../card.module.css"

/**
 * One card transaction's details. A settled one adds its settlement and what the merchant sends.
 * Report a problem waits for the disputes design, so it does nothing yet.
 */
export function CardTransactionModal({
  card,
  current,
  transactionId,
  onClose,
}: {
  card: CardPage
  current: Card
  transactionId: string
  onClose: () => void
}) {
  const now = useStore(useSession().page.wallClock)
  const read = useStore(card.transaction(current.cardId, transactionId))
  const detail =
    read.status === "ready" && read.value ? selectCardDetail(read.value, current, now) : undefined
  return (
    <Modal variant="bare" label={copy.title} onClose={onClose}>
      <div className={styles.column} data-testid="card-transaction">
        <div className={styles.row}>
          <span />
          <TopNavIconButton icon="x" ariaLabel={copy.close} onClick={onClose} />
        </div>
        {read.status === "failed" ? (
          <div className={`${styles.box} ${styles.center}`} role="alert">
            <b>{copy.view.failedHeading}</b>
            <PrimaryGradientButton
              title={copy.tryAgain}
              buttonStyle="secondary"
              onClick={() => card.transaction(current.cardId, transactionId).refresh()}
            />
          </div>
        ) : !detail ? (
          <SkeletonBlock width="100%" height={240} radius={16} />
        ) : (
          <>
            <div className={styles.row} style={{ justifyContent: "flex-start" }}>
              <GradientInitialAvatar name={detail.row.merchant} size={44} />
              <div className={styles.column} style={{ gap: 0 }}>
                <b style={{ fontSize: 18 }}>{detail.row.merchant}</b>
                {detail.description && <span className={styles.small}>{detail.description}</span>}
              </div>
            </div>
            <div className={styles.row} style={{ justifyContent: "flex-start" }}>
              <span
                className={styles.amount}
                style={{
                  fontSize: 34,
                  color: detail.row.credit ? "var(--accent-green)" : undefined,
                }}
              >
                {detail.row.amount}
              </span>
              <StatusPill label={detail.row.status ?? copy.status.settled} />
            </div>
            <div>
              {detail.purchase.map(([label, value]) => (
                <ConfirmationSheetDetailRow key={label} label={label} value={value} />
              ))}
            </div>
            {detail.settlement.length > 0 && (
              <div>
                {detail.settlement.map(([label, value]) => (
                  <ConfirmationSheetDetailRow key={label} label={label} value={value} />
                ))}
              </div>
            )}
            {detail.pending && <div className={styles.banner}>{copy.detail.held}</div>}
            <PrimaryGradientButton title={copy.detail.report} buttonStyle="secondary" isDisabled />
          </>
        )}
      </div>
    </Modal>
  )
}
