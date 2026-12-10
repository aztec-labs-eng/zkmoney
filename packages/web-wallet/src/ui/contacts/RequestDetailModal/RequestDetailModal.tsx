import type { ReactNode } from "react"
import type { PaymentRequest } from "@obsidion/front-core"
import { formatUnits } from "viem"
import { WalletError } from "@obsidion/core/errors"
import { useStore } from "@obsidion/front-core/react"
import { localDay } from "@obsidion/wallet-features/dateLabels"
import {
  ConfirmationSheetDetailRow,
  GradientInitialAvatar,
  Icon,
  PrimaryGradientButton,
  StatusBadge,
  type StatusBadgeStyle,
} from "@obsidion/web-ds"
import cancelArt from "../../../assets/contacts/cancel-request.webp"
import { l2TxUrl } from "../../../lib/explorer"
import { rowTimestamp, shortAddr, usdBalance } from "../../parts/format"
import { Modal, ModalSteps } from "../../parts/Modal"
import { PayModalChrome } from "../../parts/PayModalChrome"
import { useLocation, useNavigate } from "react-router-dom"
import flowStyles from "../../parts/flow/flow.module.css"
import { settleStep, useStepDir } from "../../parts/flow/useFlowSteps"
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
import { savedTagName } from "@obsidion/wallet-features/contactName"
import { useContactDirectory } from "../../../session/contacts"

/** How deep each step sits, so a step back swaps the other way. */
const STEP_DEPTH = { detail: 0, confirm: 1, cancelled: 2 } as const

const STATUS_VIEW: Record<PaymentRequest["status"], { label: string; badge: StatusBadgeStyle }> = {
  pending: { label: copy.status.pending, badge: "awaitingClaim" },
  fulfilled: { label: copy.status.fulfilled, badge: "paid" },
  declined: { label: copy.status.declined, badge: "failed" },
  cancelled: { label: copy.status.cancelled, badge: "cancelled" },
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
    <Modal variant="create" label={copy.cancel.title} step="confirm" onClose={onClose}>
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
    <Modal variant="create" label={copy.cancel.done} step="cancelled">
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
  saved = true,
  initialStep = "detail",
  remind = "idle",
  onRemind,
  onClose,
}: {
  requestId: string
  tag?: string
  /** Whether the person is a saved contact, which colors their avatar. Default true. */
  saved?: boolean
  initialStep?: "detail" | "confirm"
  remind?: RemindState
  /** Offers Remind beside Cancel on an open outgoing request. */
  onRemind?: () => void
  onClose: () => void
}) {
  const session = useSession()
  const { contacts } = useContactDirectory()
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const flow = useScreenFlow({ onClose }, (latest) =>
    openRequestDetailFlow(requestDetailFlowDeps(session, requestId, initialStep), latest),
  )
  const { row, failure, step, busy } = useStore(flow.state)
  const today = useStore(session.page.wallClock, localDay)
  const dir = useStepDir(row ? step : "failure", STEP_DEPTH[row ? step : "detail"])
  const steps = (sheet: ReactNode) => (
    <ModalSteps
      label={copy.title}
      className={flowStyles.stepped}
      dir={dir}
      animateHeight
      onAnimationEnd={settleStep}
    >
      {sheet}
    </ModalSteps>
  )

  if (!row) {
    if (!failure) return null
    return steps(
      <Modal variant="create" label={copy.title} step="failure" onClose={onClose}>
        <div className="ww-create-modal__body">
          <div className={styles.cancelConfirm}>
            <span className={styles.cancelConfirmTitle}>{copy.title}</span>
            <span>{errorMessage(new WalletError(failure))}</span>
          </div>
        </div>
      </Modal>,
    )
  }

  if (step === "cancelled") return steps(<RequestCancelledModal />)

  if (step === "confirm") {
    return steps(
      <CancelRequestConfirmModal
        busy={busy}
        onConfirm={() => void flow.cancel()}
        onClose={onClose}
      />,
    )
  }

  const { config } = session.page
  const status = STATUS_VIEW[row.status]
  const txHash = row.fulfillmentTxHash
  const handle = tag ?? row.contactTag
  const chatPath = handle ? `/contacts/${encodeURIComponent(handle)}` : null
  // On the chat page itself, closing the sheet is the way there.
  const openChat = chatPath
    ? () => {
        onClose()
        if (pathname !== chatPath) navigate(chatPath)
      }
    : undefined
  return steps(
    <Modal variant="bare" className="ww-txd" label={copy.title} step="detail" onClose={onClose}>
      <PayModalChrome
        onClose={onClose}
        avatar={
          <GradientInitialAvatar
            name={(handle && savedTagName(handle, contacts)) || handle || copy.title}
            tone={saved ? "friend" : "other"}
            size={52}
          />
        }
        title={copy.title}
        subtitle={
          openChat ? (
            <button type="button" className="zkm-btn-reset ww-txd__link" onClick={openChat}>
              {fmt(copy.handle, { handle })}
              <Icon name="chevron-right" size={9} color="currentColor" />
            </button>
          ) : (
            copy.viaPaylink
          )
        }
        onAvatar={openChat}
        avatarLabel={handle ? fmt(copy.openChat, { handle }) : undefined}
      />

      <div className="ww-review-card">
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
              "--"
            )
          }
        />
        <div className={styles.reviewCardDivider} />
        <ConfirmationSheetDetailRow
          label={copy.rows.status}
          value={<StatusBadge label={status.label} badgeStyle={status.badge} clock={false} />}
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
    </Modal>,
  )
}
