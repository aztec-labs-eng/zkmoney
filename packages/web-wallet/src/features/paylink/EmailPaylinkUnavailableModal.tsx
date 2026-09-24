import { PrimaryGradientButton, StatusBadge } from "@obsidion/web-ds"
import { Modal } from "../../ui/Modal"
import {
  EMAIL_PAYLINK_UNAVAILABLE_MESSAGE,
  EMAIL_PAYLINK_UNAVAILABLE_TITLE,
} from "./paylinkUiPolicy"
import type { PaymentLink } from "./types"

/**
 * Home's answer to an email link while email paylinks are off: the notice where the claim prompt
 * would be. For a link that funds this account's pending registration the reservation is named,
 * leads to its registration page, and Close keeps the link stashed — the signup still owns it.
 */
export function EmailPaylinkUnavailableModal({
  link,
  registrationTag,
  onCheckRegistration,
  onClose,
}: {
  link: PaymentLink
  /** The pending name this link was meant to fund. */
  registrationTag?: string
  onCheckRegistration?: () => void
  onClose: () => void
}) {
  return (
    <Modal variant="create" label={EMAIL_PAYLINK_UNAVAILABLE_TITLE} onClose={onClose}>
      <div className="ww-create-modal__body">
        <div className="ww-claim-modal__head">
          <StatusBadge
            label={link.status === "claimed" ? "Claimed" : "Unclaimed"}
            badgeStyle={link.status === "claimed" ? "pending" : "awaitingClaim"}
          />
          {link.amount && <span className="ww-claim-modal__amount">${link.amount}</span>}
          <div className="ww-claim-modal__copy">
            <span className="ww-claim-modal__title">{EMAIL_PAYLINK_UNAVAILABLE_TITLE}</span>
            <span className="ww-claim-modal__sub" role="status">
              {EMAIL_PAYLINK_UNAVAILABLE_MESSAGE}
            </span>
            {registrationTag && (
              <span className="ww-claim-modal__sub">
                @{registrationTag} stays reserved for you and still needs its deposit.
              </span>
            )}
          </div>
        </div>
        <div className="ww-claim-modal__actions">
          {onCheckRegistration && (
            <PrimaryGradientButton title="Check registration" onClick={onCheckRegistration} />
          )}
          <PrimaryGradientButton title="Close" buttonStyle="dark" onClick={onClose} />
        </div>
      </div>
    </Modal>
  )
}
