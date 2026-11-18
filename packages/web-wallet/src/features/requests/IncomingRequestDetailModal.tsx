import { useState } from "react"
import { Modal } from "../../ui/Modal"
import type { PaymentRequest } from "@obsidion/front-core"
import {
  ConfirmationSheetDetailRow,
  Icon,
  PrimaryGradientButton,
  StatusBadge,
} from "@obsidion/web-ds"
import { whenLabel } from "../../ui/detailRows"
import { requestAmountLabel } from "../../ui/format"
import { PayModalChrome } from "../../ui/PayModalChrome"
import { fmt } from "../../lib/fmt"
import copy from "./IncomingRequestDetailModal.copy"
import { PaidAnotherWay } from "./PaidAnotherWay/PaidAnotherWay"

/**
 * "You owe" sheet for a pending incoming request: Decline or go pay it. A request from outside the
 * contact book carries a warning, and paying it saves the requester. `onPaidAnotherWay` offers
 * telling the requester it was paid outside zk.money, once.
 */
export function IncomingRequestDetailModal({
  request,
  fromNonContact = false,
  onClose,
  onDecline,
  onSend,
  onPaidAnotherWay,
}: {
  request: PaymentRequest
  fromNonContact?: boolean
  onClose: () => void
  onDecline: () => void
  onSend: () => void
  /** Rejects when the claim did not reach the requester. */
  onPaidAnotherWay?: () => Promise<void>
}) {
  const [telling, setTelling] = useState(false)
  const amount = requestAmountLabel(request.amount)
  const handle = `${request.contactTag}.zk.money`
  const chrome = (
    <PayModalChrome
      name={request.contactTag}
      title={amount}
      subtitle={
        <>
          <span className="ww-txd__owe">{copy.youOwe}</span>
          {whenLabel(request.createdAt)}
        </>
      }
      onClose={onClose}
    />
  )
  if (telling && onPaidAnotherWay) {
    return (
      <Modal
        variant="bare"
        label={copy.paidAnotherWay}
        className="ww-txd ww-txd--request"
        onClose={onClose}
      >
        {chrome}
        <PaidAnotherWay
          tag={request.contactTag}
          onTell={onPaidAnotherWay}
          onBack={() => setTelling(false)}
          onDone={onClose}
        />
      </Modal>
    )
  }
  return (
    <Modal variant="bare" label="Payment request" className="ww-txd ww-txd--request" onClose={onClose}>
      {chrome}
      {fromNonContact && (
        <div className="ww-withdraw__warning" data-tone="warning" role="note">
          <span className="ww-withdraw__warning-head">
            <Icon name="shield-exclamation" size={16} />
            {handle} is not in your contacts
          </span>
          <div className="ww-withdraw__warning-body">
            <p>
              Only send if you know who this is. After accepting, zk.money cannot reverse a payment.
            </p>
          </div>
        </div>
      )}
      <div className="ww-txd__card">
        {fromNonContact && <ConfirmationSheetDetailRow label="From" value={handle} />}
        <ConfirmationSheetDetailRow
          label="Status"
          value={
            request.claimedPaid ? (
              <StatusBadge label={copy.toConfirm} badgeStyle="pending" />
            ) : (
              <StatusBadge label={copy.unpaid} badgeStyle="awaitingClaim" />
            )
          }
        />
        {!fromNonContact && <ConfirmationSheetDetailRow label="To" value={handle} />}
        {request.note && <ConfirmationSheetDetailRow label="Note" value={request.note} />}
        <ConfirmationSheetDetailRow label="Fee" value="Free" />
        {!fromNonContact && (
          <>
            <hr className="ww-divider" />
            <ConfirmationSheetDetailRow label="Amount" value={amount} />
          </>
        )}
      </div>
      <div className="ww-txd__actions">
        <PrimaryGradientButton title={copy.decline} buttonStyle="secondary" onClick={onDecline} />
        <PrimaryGradientButton title="Send" onClick={onSend} />
      </div>
      {request.claimedPaid ? (
        <p className="ww-invite-modal-foot">{fmt(copy.told, { tag: request.contactTag })}</p>
      ) : (
        onPaidAnotherWay && (
          <p className="ww-invite-modal-foot">
            <button
              type="button"
              className="zkm-btn-reset ww-invite__link"
              onClick={() => setTelling(true)}
            >
              {copy.paidAnotherWay}
            </button>
          </p>
        )
      )}
    </Modal>
  )
}
