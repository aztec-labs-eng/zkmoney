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
import { lookUpUnsavedContact, saveUnsavedContact } from "../contacts/unsavedContact"

type AddState = "idle" | "adding" | "added" | "changed" | "failed"

const ADD_ERROR: Partial<Record<AddState, string>> = {
  changed: "This tag's details changed. Search for it to add it.",
  failed: "Couldn't add this contact. Try again.",
}

/**
 * "You owe" sheet for a pending incoming request: Decline or go pay it. A request from outside the
 * contact book offers to save the requester; paying it saves them too.
 */
export function IncomingRequestDetailModal({
  request,
  fromNonContact = false,
  onClose,
  onDecline,
  onSend,
  onAdded,
}: {
  request: PaymentRequest
  fromNonContact?: boolean
  /** The requester was saved, so the request now leaves the non-contact inbox. */
  onAdded?: () => void
  onClose: () => void
  onDecline: () => void
  onSend: () => void
}) {
  const amount = requestAmountLabel(request.amount)
  const handle = `${request.contactTag}.zk.money`
  const [add, setAdd] = useState<AddState>("idle")
  const addContact = async () => {
    setAdd("adding")
    try {
      const contact = await lookUpUnsavedContact(request.contactTag)
      const result = contact ? await saveUnsavedContact(contact) : "failed"
      setAdd(result)
      if (result === "added") onAdded?.()
    } catch (e) {
      console.warn(e)
      setAdd("failed")
    }
  }
  return (
    <Modal variant="bare" label="Payment request" className="ww-txd ww-txd--request" onClose={onClose}>
      <PayModalChrome
        name={request.contactTag}
        title={amount}
        subtitle={
          <>
            <span className="ww-txd__owe">You owe</span>
            {whenLabel(request.createdAt)}
          </>
        }
        onClose={onClose}
      />
      {fromNonContact && (
        <div className="ww-txd__add-contact" data-added={add === "added" || undefined}>
          <Icon name={add === "added" ? "check-circle" : "user-follow"} size={20} />
          <span className="ww-txd__add-contact-text">
            <strong>
              {add === "added" ? "Added to your contacts" : `Add ${request.contactTag}?`}
            </strong>
            {add !== "added" && <span>{handle} is not in your contacts yet.</span>}
          </span>
          {add !== "added" && (
            <button
              type="button"
              className="zkm-btn-reset zkm-pressable ww-txd__add-contact-btn"
              disabled={add === "adding"}
              onClick={() => void addContact()}
            >
              {add === "adding" ? "Adding…" : "Add contact"}
            </button>
          )}
        </div>
      )}
      {ADD_ERROR[add] && (
        <p role="alert" className="ww-txd__add-contact-error">
          {ADD_ERROR[add]}
        </p>
      )}
      <div className="ww-txd__card">
        {fromNonContact && <ConfirmationSheetDetailRow label="From" value={handle} />}
        <ConfirmationSheetDetailRow
          label="Status"
          value={<StatusBadge label="Unpaid" badgeStyle="awaitingClaim" />}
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
        <PrimaryGradientButton title="Decline" buttonStyle="dark" onClick={onDecline} />
        <PrimaryGradientButton title="Send" onClick={onSend} />
      </div>
    </Modal>
  )
}
