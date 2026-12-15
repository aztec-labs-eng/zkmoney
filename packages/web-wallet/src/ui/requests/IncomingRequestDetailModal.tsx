import { useLocation, useNavigate } from "react-router-dom"
import { Modal, ModalSteps } from "../parts/Modal"
import flowStyles from "../parts/flow/flow.module.css"
import { settleStep } from "../parts/flow/useFlowSteps"
import { requestMoney, type PaymentRequest } from "@obsidion/front-core"
import {
  ConfirmationSheetDetailRow,
  FocusAmount,
  FocusSheet,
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
 * contact book is its own sheet (Figma 2637:49539): a warning, the requester's tag to their chat,
 * and Pay, which saves the requester.
 */
export function IncomingRequestDetailModal({
  request,
  savedName,
  fromNonContact = false,
  now,
  onClose,
  onDecline,
  onSend,
}: {
  request: PaymentRequest
  /** The name the account saved for the requester, shown in place of their tag. */
  savedName?: string
  fromNonContact?: boolean
  /** Which day reads as today. */
  now: number
  onClose: () => void
  onDecline: () => void
  onSend: () => void
}) {
  const amount = requestAmountLabel(requestMoney(request))
  const handle = `${request.contactTag}.zk.money`
  const shown = savedName ?? handle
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
  if (fromNonContact) {
    const words = copy.nonContact
    return (
      <Modal
        variant="bare"
        step="request"
        label={words.title}
        className="ww-focus-sheet"
        onClose={onClose}
      >
        <FocusSheet
          title={words.title}
          plainFocus
          focus={<FocusAmount amount={amount} />}
          actionsRow
          actions={
            <>
              <PrimaryGradientButton
                title={copy.decline}
                buttonStyle="secondary"
                onClick={onDecline}
              />
              <PrimaryGradientButton title={words.pay} onClick={onSend} />
            </>
          }
          footer={fmt(words.savesContact, { handle })}
          onClose={onClose}
        >
          <div className="ww-withdraw__warning" data-tone="warning" role="note">
            <span className="ww-withdraw__warning-head">
              <Icon name="shield-exclamation" size={16} />
              {fmt(words.notContact, { handle })}
            </span>
            <div className="ww-withdraw__warning-body">
              <p>{words.warning}</p>
            </div>
          </div>
          <div className="ww-txd__card">
            <ConfirmationSheetDetailRow
              label={words.requestedBy}
              value={
                openChat ? (
                  <button type="button" className="zkm-btn-reset ww-txd__link" onClick={openChat}>
                    {`@${handle}`}
                  </button>
                ) : (
                  `@${handle}`
                )
              }
            />
            {request.note && <ConfirmationSheetDetailRow label={copy.note} value={request.note} />}
            <ConfirmationSheetDetailRow
              label={copy.date}
              value={whenLabel(request.createdAt, now)}
            />
            <ConfirmationSheetDetailRow label={copy.fee} value={copy.free} />
          </div>
        </FocusSheet>
      </Modal>
    )
  }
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
          name={savedName ?? request.contactTag}
          colorKey={request.contactTag}
          onAvatar={openChat}
          avatarLabel={fmt(copy.openChat, { name: savedName ?? `@${request.contactTag}` })}
          title={copy.title}
          subtitle={
            openChat ? (
              <button type="button" className="zkm-btn-reset ww-txd__link" onClick={openChat}>
                {shown}
                <Icon name="chevron-right" size={9} color="currentColor" />
              </button>
            ) : (
              shown
            )
          }
          onClose={onClose}
        />
        <div className="ww-txd__card">
          <ConfirmationSheetDetailRow
            label={copy.status}
            value={<StatusBadge label={copy.unpaid} badgeStyle="awaitingClaim" clock={false} />}
          />
          <ConfirmationSheetDetailRow label={copy.to} value={handle} />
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
