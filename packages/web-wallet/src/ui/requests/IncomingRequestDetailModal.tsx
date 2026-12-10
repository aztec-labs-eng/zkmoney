import { useLocation, useNavigate } from "react-router-dom"
import { Modal, ModalSteps } from "../parts/Modal"
import flowStyles from "../parts/flow/flow.module.css"
import { settleStep } from "../parts/flow/useFlowSteps"
import type { PaymentRequest } from "@obsidion/front-core"
import {
  ConfirmationSheetDetailRow,
  Icon,
  PrimaryGradientButton,
  StatusBadge,
} from "@obsidion/web-ds"
import { whenLabel } from "../parts/detailRows"
import { requestAmountLabel } from "../parts/format"
import { PayModalChrome } from "../parts/PayModalChrome"
import { fmt } from "../../lib/fmt"
import copy from "@obsidion/wallet-features/requests/IncomingRequestDetailModal/IncomingRequestDetailModal.copy"

/**
 * The sheet for a pending request to you: Decline or go pay it. A request from outside the
 * contact book carries a warning, and paying it saves the requester.
 */
export function IncomingRequestDetailModal({
  request,
  fromNonContact = false,
  now,
  onClose,
  onDecline,
  onSend,
}: {
  request: PaymentRequest
  fromNonContact?: boolean
  /** Which day reads as today. */
  now: number
  onClose: () => void
  onDecline: () => void
  onSend: () => void
}) {
  const amount = requestAmountLabel(request.amount)
  const handle = `${request.contactTag}.zk.money`
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const chatPath = request.contactTag ? `/contacts/${encodeURIComponent(request.contactTag)}` : null
  // On the chat page itself, closing the sheet is the way there.
  const openChat = chatPath
    ? () => {
        onClose()
        if (pathname !== chatPath) navigate(chatPath)
      }
    : undefined
  // Hosted, so Send slides the pay sheet in over it.
  return (
    <ModalSteps
      hosted
      label={copy.label}
      className={flowStyles.stepped}
      animateHeight
      onAnimationEnd={settleStep}
    >
      <Modal variant="bare" label={copy.label} className="ww-txd" step="request" onClose={onClose}>
        <PayModalChrome
          name={request.contactTag}
          saved={!fromNonContact}
          onAvatar={openChat}
          avatarLabel={fmt(copy.openChat, { tag: request.contactTag })}
          title={copy.title}
          subtitle={
            openChat ? (
              <button type="button" className="zkm-btn-reset ww-txd__link" onClick={openChat}>
                {handle}
                <Icon name="chevron-right" size={9} color="currentColor" />
              </button>
            ) : (
              handle
            )
          }
          onClose={onClose}
        />
        {fromNonContact && (
          <div className="ww-withdraw__warning" data-tone="warning" role="note">
            <span className="ww-withdraw__warning-head">
              <Icon name="shield-exclamation" size={16} />
              {fmt(copy.notContact, { handle })}
            </span>
            <div className="ww-withdraw__warning-body">
              <p>{copy.notContactWarning}</p>
            </div>
          </div>
        )}
        <div className="ww-txd__card">
          {fromNonContact && <ConfirmationSheetDetailRow label={copy.from} value={handle} />}
          <ConfirmationSheetDetailRow
            label={copy.status}
            value={<StatusBadge label={copy.unpaid} badgeStyle="awaitingClaim" clock={false} />}
          />
          {!fromNonContact && <ConfirmationSheetDetailRow label={copy.to} value={handle} />}
          {request.note && <ConfirmationSheetDetailRow label={copy.note} value={request.note} />}
          <ConfirmationSheetDetailRow label={copy.date} value={whenLabel(request.createdAt, now)} />
          <ConfirmationSheetDetailRow label={copy.fee} value={copy.free} />
          <hr className="ww-divider" />
          <ConfirmationSheetDetailRow label={copy.amount} value={amount} />
        </div>
        <div className="ww-txd__actions">
          <PrimaryGradientButton title={copy.decline} buttonStyle="secondary" onClick={onDecline} />
          <PrimaryGradientButton title={copy.send} onClick={onSend} />
        </div>
      </Modal>
    </ModalSteps>
  )
}
