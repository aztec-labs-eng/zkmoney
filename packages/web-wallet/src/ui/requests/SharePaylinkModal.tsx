import { useMemo } from "react"
import { buildRequestShareUrl, requestMoney, type PaymentRequest } from "@obsidion/front-core"
import {
  ConfirmationSheetDetailRow,
  GradientText,
  Icon,
  PrimaryGradientButton,
  StatusBadge,
} from "@obsidion/web-ds"
import { requestAmountLabel, rowTimestamp } from "../parts/format"
import { useLinkSharing } from "../parts/hooks"
import { Modal } from "../parts/Modal"
import {
  linkExpiryLabel,
  requestShareStatus,
  requestShareText,
} from "@obsidion/wallet-features/requests/shareView"
import { usePhoneLayout } from "../parts/usePhoneLayout"
import { requestLinkOrigin } from "@obsidion/wallet-features/flows/requests/requestLinkCreation"
import { useStore } from "@obsidion/front-core/react"
import { useSession } from "../../session/session"
import { useShortRequestLink } from "@obsidion/wallet-features/flows/requests/useShortRequestLink"
import { fmt } from "../../lib/fmt"
import paylinkCopy from "@obsidion/wallet-features/requests/SharePaylinkModal/SharePaylinkModal.copy"

/**
 * Share step of the request-paylink flow (ULT-671), doubling as the detail sheet for a persisted
 * link row: share/copy or cancel the link while it's unpaid, and see who paid once it's fulfilled.
 */
export function SharePaylinkModal({
  request,
  requesterTag,
  paidBy,
  justCreated = false,
  onCancel,
  onClose,
}: {
  request: PaymentRequest
  requesterTag: string
  /** Who paid a fulfilled link: its zk.money payer, or the way its payer said they paid. */
  paidBy?: string
  /** Opened straight from the create step: the sheet reads as a result, not a form. */
  justCreated?: boolean
  /** Offers Cancel beside Share on an unpaid link. */
  onCancel?: () => void
  onClose: () => void
}) {
  const session = useSession()
  const { network } = session
  const money = requestMoney(request)
  const full =
    buildRequestShareUrl(request, requesterTag, requestLinkOrigin(location.origin, network)) ??
    undefined
  // A request with no short link yet publishes one on its first share, as Receive does.
  const unpublished = useMemo(
    () =>
      full && !request.shortLink
        ? {
            requestId: request.id,
            url: full,
            amountAtomic: request.amountAtomic,
            tokenDecimals: request.tokenDecimals,
          }
        : undefined,
    [full, request.shortLink, request.id, request.amountAtomic, request.tokenDecimals],
  )
  const short = useShortRequestLink(session, unpublished)
  const url = request.shortLink ?? short.url
  const sharing = useLinkSharing(session.page, url, paylinkCopy.shareTitle, requestShareText(money))
  const { copied } = sharing
  const copy = () => {
    short.publish()
    return sharing.copy()
  }
  const share = () => {
    short.publish()
    return sharing.share()
  }
  const phone = usePhoneLayout()
  const now = useStore(session.page.wallClock)
  const status = requestShareStatus(request, now)
  const expiry = linkExpiryLabel(request.expiresAt, now)
  const amountLabel = requestAmountLabel(money)
  const heading = justCreated ? paylinkCopy.ready : paylinkCopy.title
  const nextStep =
    money.atomic > 0n
      ? fmt(paylinkCopy.nextStepAmount, { amount: amountLabel })
      : paylinkCopy.nextStep

  return (
    <Modal variant="create" label={paylinkCopy.title} onClose={onClose}>
      <div className="ww-create-modal__body">
        <div className="ww-share-modal__head">
          <span className="ww-share-modal__badge">
            <Icon name={justCreated ? "check" : "link"} size={32} color="#fff" />
          </span>
          <span className="ww-share-modal__title">{heading}</span>
          <div className="ww-share-modal__hero">
            {money.atomic > 0n && (
              <GradientText size={50} weight={700}>
                {amountLabel}
              </GradientText>
            )}
            {status.active && <span className="ww-share-modal__caption">{nextStep}</span>}
            <div className="ww-share-modal__meta">
              <span className="ww-share-modal__date">{rowTimestamp(request.createdAt, now)}</span>
            </div>
          </div>
        </div>

        {status.active &&
          (url && onCancel ? (
            <div className="ww-share-modal__buttons">
              <PrimaryGradientButton
                title={paylinkCopy.cancelRequest}
                buttonStyle="secondary"
                onClick={onCancel}
              />
              <PrimaryGradientButton
                title={
                  copied ? paylinkCopy.copied : phone ? paylinkCopy.share : paylinkCopy.copyLink
                }
                onClick={() => void (phone ? share() : copy())}
              />
            </div>
          ) : url ? (
            <div className="ww-share-modal__buttons">
              <PrimaryGradientButton
                title={copied ? paylinkCopy.copied : paylinkCopy.copyLink}
                buttonStyle="secondary"
                onClick={() => void copy()}
              />
              {phone && (
                <PrimaryGradientButton title={paylinkCopy.share} onClick={() => void share()} />
              )}
            </div>
          ) : (
            <>
              <span className="zkm-type-body-sm" style={{ color: "var(--text-secondary)" }}>
                {paylinkCopy.notShareable}
              </span>
              {onCancel && (
                <PrimaryGradientButton
                  title={paylinkCopy.cancelRequest}
                  buttonStyle="secondary"
                  onClick={onCancel}
                />
              )}
            </>
          ))}

        <div className="ww-review-card">
          <ConfirmationSheetDetailRow
            label={paylinkCopy.status}
            value={<StatusBadge label={status.label} badgeStyle={status.badgeStyle} />}
          />
          {request.note && (
            <ConfirmationSheetDetailRow label={paylinkCopy.note} value={request.note} />
          )}
          {status.active && expiry && (
            <ConfirmationSheetDetailRow label={paylinkCopy.linkExpiry} value={expiry} />
          )}
          {paidBy && request.status === "fulfilled" && (
            <ConfirmationSheetDetailRow label={paylinkCopy.paidBy} value={paidBy} />
          )}
        </div>
      </div>
    </Modal>
  )
}
