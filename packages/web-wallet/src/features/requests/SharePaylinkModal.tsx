import { buildRequestShareUrl, type PaymentRequest } from "@obsidion/front-core"
import {
  ConfirmationSheetDetailRow,
  GradientText,
  Icon,
  PrimaryGradientButton,
  StatusBadge,
} from "@obsidion/web-ds"
import { requestAmountLabel, rowTimestamp } from "../../ui/format"
import { Modal } from "../../ui/Modal"
import { linkExpiryLabel, requestShareStatus, shareDisplayUrl } from "./shareView"
import { useRequestLinkSharing } from "./useRequestLinkSharing"

/**
 * Share step of the request-paylink flow (ULT-671), doubling as the detail sheet for a persisted
 * link row: share/copy the link while it's unpaid, and see who paid once it's fulfilled.
 *
 * The sheet offers no cancel. A minted request link is a bearer document whose SIPA is already
 * broadcast, so nothing local can revoke it — the feed row owns removing the row.
 */
export function SharePaylinkModal({
  request,
  requesterTag,
  payer,
  onClose,
}: {
  request: PaymentRequest
  requesterTag: string
  payer?: { displayName: string }
  onClose: () => void
}) {
  const url = buildRequestShareUrl(request, requesterTag, location.origin) ?? undefined
  const { copied, copy, share } = useRequestLinkSharing(url)
  const status = requestShareStatus(request, Date.now())
  const expiry = linkExpiryLabel(request.expiresAt, Date.now())
  const amountLabel = requestAmountLabel(request.amount)
  // An any-amount link has no figure to promise, so it states who bears the fee and stops there.
  const quotable = request.amount > 0

  return (
    <Modal variant="create" label="Request via paylink" onClose={onClose}>
      <div className="ww-create-modal__body">
        <div className="ww-share-modal__head">
          <span className="ww-share-modal__badge">
            <Icon name="link" size={32} color="#fff" />
          </span>
          <div className="ww-share-modal__hero">
            <GradientText size={50} weight={700}>
              {amountLabel}
            </GradientText>
            <div className="ww-share-modal__meta">
              {url && (
                <button
                  type="button"
                  className="zkm-btn-reset ww-share-modal__link"
                  aria-label="Copy link"
                  onClick={() => void copy()}
                >
                  {shareDisplayUrl(url)}
                  <Icon name={copied ? "check" : "copy"} size={16} />
                </button>
              )}
              <span className="ww-share-modal__date">{rowTimestamp(request.createdAt)}</span>
            </div>
          </div>
        </div>

        {status.active &&
          (url ? (
            <div className="ww-share-modal__buttons">
              <PrimaryGradientButton
                title={copied ? "Copied!" : "Copy link"}
                buttonStyle="dark"
                onClick={() => void copy()}
              />
              <PrimaryGradientButton title="Share" onClick={() => void share()} />
            </div>
          ) : (
            <span className="zkm-type-body-sm" style={{ color: "var(--text-secondary)" }}>
              This older request cannot be shared again.
            </span>
          ))}

        <div className="ww-review-card">
          <ConfirmationSheetDetailRow
            label="Status"
            value={<StatusBadge label={status.label} badgeStyle={status.badgeStyle} />}
          />
          {request.note && <ConfirmationSheetDetailRow label="Note" value={request.note} />}
          {status.active && expiry && (
            <ConfirmationSheetDetailRow label="Link expiry" value={expiry} />
          )}
          {payer && request.status === "fulfilled" && (
            <ConfirmationSheetDetailRow label="Paid by" value={payer.displayName} />
          )}
          {status.active && (
            <>
              <ConfirmationSheetDetailRow label="Fee" value="Paid by sender" />
              {quotable && (
                <>
                  <div className="ww-review-card__divider" />
                  <ConfirmationSheetDetailRow label="Received" value={amountLabel} />
                </>
              )}
            </>
          )}
        </div>

        {status.active && quotable && (
          <p className="ww-fee-note">
            <Icon name="info-circle" size={16} />
            <span>
              You receive {amountLabel}. The fee is added to the sender's total if they pay from an
              external wallet.
            </span>
          </p>
        )}

        {status.active && (
          <div className="ww-info-section">
            <GradientText size={16} weight={700}>
              Additional information
            </GradientText>
            <div className="ww-info-card">
              <span className="ww-info-card__icon">
                <Icon name="calendar-x" size={24} />
              </span>
              <span className="ww-info-card__text">
                <span className="ww-info-card__title">Link expiry</span>
                <span className="ww-info-card__body">
                  After expiry, this paylink can no longer be used. To request again, generate a new
                  paylink.
                </span>
              </span>
            </div>
          </div>
        )}
      </div>
    </Modal>
  )
}
