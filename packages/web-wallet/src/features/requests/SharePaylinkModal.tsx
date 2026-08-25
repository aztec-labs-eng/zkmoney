import { useEffect, useState } from "react"
import { buildRequestShareUrl, type PaymentRequest } from "@obsidion/front-core"
import {
  ConfirmationSheetDetailRow,
  GradientText,
  Icon,
  PrimaryGradientButton,
  StatusBadge,
} from "@obsidion/web-ds"
import { showErrorModal, showReportableError } from "../../errors/errorModal"
import { requestAmountLabel, rowTimestamp } from "../../ui/format"
import { Modal } from "../../ui/Modal"
import { CancelRequestConfirmModal, RequestCancelledModal } from "../contacts/RequestDetailModal"
import { cancelRequestById } from "../contacts/requestActions"
import { linkExpiryLabel, requestShareStatus, shareDisplayUrl } from "./shareView"
import { useRequestLinkSharing } from "./useRequestLinkSharing"

/**
 * Share step of the request-paylink flow (ULT-671), doubling as the detail sheet for a persisted
 * link row: share/copy the link while it's unpaid, see who paid once it's fulfilled, cancel it
 * (through the shared confirm sheet).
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
  const [phase, setPhase] = useState<"view" | "confirm" | "cancelled">("view")
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (phase !== "cancelled") return
    const t = setTimeout(onClose, 1600)
    return () => clearTimeout(t)
  }, [phase, onClose])

  // `request` is a snapshot; a cancel refused by storage means the row settled meanwhile, and the
  // live feed behind this sheet already shows how.
  const cancel = () => {
    if (busy) return
    setBusy(true)
    void cancelRequestById(request.id)
      .then((applied) => {
        if (applied) {
          setPhase("cancelled")
          return
        }
        showErrorModal({
          title: "Paylink not cancelled",
          message: "This paylink was already paid or closed, so there is nothing to cancel.",
          context: "request-link:cancel",
        })
        onClose()
      })
      .catch((cause) =>
        showReportableError(cause, "request-link:cancel", {
          message: "The paylink wasn't cancelled — try again.",
        }),
      )
      .finally(() => setBusy(false))
  }

  if (phase === "cancelled") return <RequestCancelledModal />
  if (phase === "confirm") {
    return <CancelRequestConfirmModal busy={busy} onConfirm={cancel} onClose={onClose} />
  }

  return (
    <Modal variant="create" label="Request via paylink" onClose={onClose}>
      <div className="ww-create-modal__body">
        <div className="ww-share-modal__head">
          <span className="ww-share-modal__badge">
            <Icon name="link" size={32} color="#fff" />
          </span>
          <div className="ww-share-modal__hero">
            <GradientText size={50} weight={700}>
              {requestAmountLabel(request.amount)}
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
        </div>

        {status.active && (
          <>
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
                    After expiry, this paylink can no longer be used. To request again, generate a
                    new paylink.
                  </span>
                </span>
              </div>
            </div>
            <button
              type="button"
              className="zkm-btn-reset zkm-pressable ww-cancel-paylink"
              onClick={() => setPhase("confirm")}
            >
              Cancel paylink
            </button>
          </>
        )}
      </div>
    </Modal>
  )
}
