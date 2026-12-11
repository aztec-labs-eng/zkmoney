import { formatUnits } from "viem"
import type { PaymentRequest } from "@obsidion/front-core"
import { WalletError } from "@obsidion/core/errors"
import { useStore } from "@obsidion/front-core/react"
import { localDay } from "@obsidion/wallet-features/dateLabels"
import {
  ConfirmationSheetDetailRow,
  GradientInitialAvatar,
  GradientText,
  Icon,
  PrimaryGradientButton,
} from "@obsidion/web-ds"
import cancelArt from "../../../assets/contacts/cancel-request.webp"
import { l2TxUrl } from "../../../lib/explorer"
import { rowTimestamp, shortAddr, usdBalance } from "../../parts/format"
import { Modal } from "../../parts/Modal"
import { useScreenFlow } from "../../parts/useScreenFlow"
import { useSession } from "../../../session/session"
import {
  openRequestDetailFlow,
  requestDetailFlowDeps,
} from "@obsidion/wallet-features/flows/contacts/requestDetailFlow"
import type { RemindState } from "@obsidion/wallet-features/contacts/remind"
import remindCopy from "@obsidion/wallet-features/contacts/remind.copy"
import styles from "./RequestDetailModal.module.css"
import copy from "@obsidion/wallet-features/contacts/RequestDetailModal/RequestDetailModal.copy"
import { fmt } from "../../../lib/fmt"
import { errorMessage } from "../../../errors/catalog"

const STATUS_VIEW: Record<
  PaymentRequest["status"],
  { label: string; icon: string; color: string }
> = {
  pending: { label: copy.status.pending, icon: "clock", color: "var(--accent-gold)" },
  fulfilled: { label: copy.status.fulfilled, icon: "check", color: "#2ecc71" },
  declined: { label: copy.status.declined, icon: "x", color: "var(--accent-pink)" },
  cancelled: { label: copy.status.cancelled, icon: "x", color: "var(--accent-pink)" },
}

/** The one confirm sheet every request-cancel path goes through. */
export function CancelRequestConfirmModal({
  busy,
  onConfirm,
  onClose,
}: {
  busy: boolean
  onConfirm: () => void
  onClose: () => void
}) {
  return (
    <Modal variant="create" label={copy.cancel.title} onClose={onClose}>
      <div className="ww-create-modal__body">
        <div className={styles.cancelConfirm}>
          <img src={cancelArt} alt="" width={139} height={140} />
          <span className={styles.cancelConfirmTitle}>{copy.cancel.title}</span>
        </div>
        <button
          type="button"
          className={`zkm-btn-reset zkm-pressable ${styles.dangerBtn}`}
          disabled={busy}
          onClick={onConfirm}
        >
          {busy ? copy.cancel.cancelling : copy.cancel.action}
        </button>
      </div>
    </Modal>
  )
}

/** Post-cancel beat; the host closes it after a moment. */
export function RequestCancelledModal() {
  return (
    <Modal variant="create" label={copy.cancel.done}>
      <div className="ww-create-modal__body">
        <div className={styles.cancelConfirm}>
          <Icon name="x" size={28} color="var(--accent-pink)" />
          <span className={styles.cancelConfirmTitle}>{copy.cancel.done}</span>
        </div>
      </div>
    </Modal>
  )
}

/**
 * Detail sheet for a payment request in the contact chat (ULT-671 page 5): the stored row's
 * fields plus, for an open outgoing request, a cancel chain (confirm → local flip → "Request
 * cancelled"). Cancelling only flips the local row — the peer's copy stays until an XMTP cancel
 * signal exists. `initialStep="confirm"` enters at the confirm sheet (the bubble's and the
 * activity rows' inline Cancel). `tag` falls back to the stored row's contact tag when the caller
 * doesn't know the counterparty (a feed row).
 */
export function RequestDetailModal({
  requestId,
  tag,
  initialStep = "detail",
  remind = "idle",
  onRemind,
  onClose,
}: {
  requestId: string
  tag?: string
  initialStep?: "detail" | "confirm"
  remind?: RemindState
  /** Offers Remind beside Cancel on an open outgoing request. */
  onRemind?: () => void
  onClose: () => void
}) {
  const session = useSession()
  const flow = useScreenFlow({ onClose }, (latest) =>
    openRequestDetailFlow(requestDetailFlowDeps(session, requestId, initialStep), latest),
  )
  const { row, failure, step, busy } = useStore(flow.state)
  const today = useStore(session.page.wallClock, localDay)

  if (!row) {
    if (!failure) return null
    return (
      <Modal variant="create" label={copy.title} onClose={onClose}>
        <div className="ww-create-modal__body">
          <div className={styles.cancelConfirm}>
            <span className={styles.cancelConfirmTitle}>{copy.title}</span>
            <span>{errorMessage(new WalletError(failure))}</span>
          </div>
        </div>
      </Modal>
    )
  }

  if (step === "cancelled") return <RequestCancelledModal />

  if (step === "confirm") {
    return (
      <CancelRequestConfirmModal
        busy={busy}
        onConfirm={() => void flow.cancel()}
        onClose={onClose}
      />
    )
  }

  const { config } = session.page
  const status = STATUS_VIEW[row.status]
  const txHash = row.fulfillmentTxHash
  const handle = tag ?? row.contactTag
  return (
    <Modal variant="create" label={copy.title} onClose={onClose}>
      <div className="ww-create-modal__body">
        <div className="ww-create-modal__head">
          <GradientInitialAvatar name={handle ?? copy.title} size={64} />
          <div className="ww-share-modal__title">
            <GradientText size={24} weight={700}>
              {copy.title}
            </GradientText>
            <span className="ww-request-contact__handle">
              {handle ? fmt(copy.handle, { handle }) : copy.viaPaylink}
            </span>
          </div>
        </div>

        <div className="ww-review-card">
          <ConfirmationSheetDetailRow label={copy.rows.type} value={copy.rows.receive} />
          <ConfirmationSheetDetailRow
            label={copy.rows.amount}
            value={usdBalance(formatUnits(BigInt(row.amountAtomic), row.tokenDecimals))}
          />
          {row.note && <ConfirmationSheetDetailRow label={copy.rows.note} value={row.note} />}
          <ConfirmationSheetDetailRow
            label={copy.rows.date}
            value={rowTimestamp(row.createdAt, today)}
          />
          <ConfirmationSheetDetailRow
            label={copy.rows.hash}
            value={
              txHash ? (
                <a
                  className="ww-request-detail__hash"
                  href={l2TxUrl(config.network, config.nodeUrl, txHash)}
                  target="_blank"
                  rel="noreferrer"
                >
                  {shortAddr(txHash)}
                  <Icon name="share-box" size={16} color="currentColor" />
                </a>
              ) : (
                <span className="ww-request-detail__hash">
                  --
                  <Icon name="share-box" size={16} color="currentColor" />
                </span>
              )
            }
          />
          <div className={styles.reviewCardDivider} />
          <ConfirmationSheetDetailRow
            label={copy.rows.status}
            value={
              <span className={styles.requestDetailStatus} style={{ color: status.color }}>
                <Icon name={status.icon} size={16} color="currentColor" />
                {status.label}
              </span>
            }
          />
        </div>

        {row.direction === "outgoing" && row.status === "pending" && onRemind && (
          <div className="ww-share-modal__buttons">
            <PrimaryGradientButton
              title={copy.cancel.action}
              buttonStyle="secondary"
              onClick={flow.confirm}
            />
            <PrimaryGradientButton
              title={remindCopy[remind]}
              isLoading={remind === "sending"}
              isDisabled={remind === "sent"}
              onClick={onRemind}
            />
          </div>
        )}
        {row.direction === "outgoing" && row.status === "pending" && !onRemind && (
          <button
            type="button"
            className={`zkm-btn-reset zkm-pressable ${styles.dangerBtn}`}
            onClick={flow.confirm}
          >
            {copy.cancel.action}
          </button>
        )}
      </div>
    </Modal>
  )
}
