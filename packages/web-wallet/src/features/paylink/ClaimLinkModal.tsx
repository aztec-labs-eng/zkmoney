import {
  ConfirmationSheetDetailRow,
  GradientSpinner,
  Icon,
  PrimaryGradientButton,
  StatusBadge,
} from "@obsidion/web-ds"
import appleLogo from "../../assets/paylink/apple-logo.png"
import googleLogo from "../../assets/paylink/google-logo.png"
import { getConfig } from "../../config/env"
import { l2TxUrl } from "../../lib/explorer"
import { rowTimestamp, shortAddr } from "../../ui/format"
import { Modal } from "../../ui/Modal"
import { formatClaimCountdown } from "./claimWindow"
import type { CreateStage, PaymentLink } from "./types"
import type { EmailClaimStage } from "./emailClaim"

export type ClaimStage = CreateStage | EmailClaimStage

const STAGE_LABEL: Record<ClaimStage, string> = {
  "signing-in": "Signing in with Google...",
  "proving-jwt": "Proving your email — this can take a minute",
  "building": "Preparing transaction...",
  "proving": "Proving — this can take a minute",
  "submitting": "Submitting to the network",
}

/**
 * Claim prompt for an inbound paylink, shown over Home (ULT-671 page 6). Direct flavor offers
 * Decline / Accept; email flavor offers Claim with Google (the zkJWT path) and a Claim with Apple
 * stub. Declining only dismisses the prompt — the link stays claimable from its URL. The claim
 * itself runs through useClaimLinkFlow, which swaps this prompt for ClaimProvingModal.
 */
export function ClaimLinkModal({
  link,
  claimableInSec,
  onClose,
  onClaim,
  onClaimApple,
  onClaimToL1,
}: {
  link: PaymentLink
  /** Seconds of grace left; while set the claim buttons give way to a countdown. */
  claimableInSec?: number
  onClose: () => void
  onClaim: () => void
  onClaimApple: () => void
  /** Open the withdraw-to-Ethereum prompt instead of claiming into the wallet. */
  onClaimToL1?: () => void
}) {
  const config = getConfig()
  const claimed = link.status === "claimed"
  return (
    <Modal variant="create" label="Claim your payment" onClose={onClose}>
      <div className="ww-create-modal__body">
        <div className="ww-claim-modal__head">
          <StatusBadge
            label={claimed ? "Claimed" : "Unclaimed"}
            badgeStyle={claimed ? "pending" : "awaitingClaim"}
          />
          <span className="ww-claim-modal__amount">${link.amount}</span>
          <div className="ww-claim-modal__copy">
            <span className="ww-claim-modal__title">Claim your payment</span>
            <span className="ww-claim-modal__sub">
              {claimed
                ? "Someone already claimed these funds — this link can't be claimed again."
                : link.flavor === "email"
                ? "Confirm your email to securely receive funds in your account"
                : "Accept to receive money in your account"}
            </span>
          </div>
        </div>

        <div className="ww-review-card">
          {link.memo && <ConfirmationSheetDetailRow label="Note" value={link.memo} />}
          <ConfirmationSheetDetailRow label="Date" value={rowTimestamp(Date.now())} />
          <ConfirmationSheetDetailRow
            label="Tx Hash"
            value={
              link.txHash ? (
                <a
                  className="ww-request-detail__hash"
                  href={l2TxUrl(config.network, config.nodeUrl, link.txHash)}
                  target="_blank"
                  rel="noreferrer"
                >
                  {shortAddr(link.txHash)}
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
        </div>

        {claimed ? (
          <PrimaryGradientButton title="Go to wallet" buttonStyle="dark" onClick={onClose} />
        ) : claimableInSec != null ? (
          <div className="ww-claim-modal__actions">
            <span className="ww-claim-modal__sub">
              {`Claim available in ${formatClaimCountdown(claimableInSec)}`}
            </span>
            <PrimaryGradientButton title="Close" buttonStyle="dark" onClick={onClose} />
          </div>
        ) : link.flavor === "email" ? (
          <div className="ww-claim-modal__brand-actions">
            {onClaimToL1 && (
              <button type="button" className="zkm-btn-reset ww-claim-modal__alt" onClick={onClaimToL1}>
                Withdraw to Ethereum instead
              </button>
            )}
            <button
              type="button"
              className="zkm-btn-reset zkm-pressable ww-brand-claim-btn"
              onClick={onClaim}
            >
              <img src={googleLogo} alt="" width={20} height={20} />
              Claim with Google
            </button>
            <span className="ww-claim-modal__or">or</span>
            <button
              type="button"
              className="zkm-btn-reset zkm-pressable ww-brand-claim-btn"
              onClick={onClaimApple}
            >
              <img src={appleLogo} alt="" width={16} height={20} />
              Claim with Apple
            </button>
          </div>
        ) : (
          <>
            <div className="ww-claim-modal__actions">
              <PrimaryGradientButton title="Decline" buttonStyle="dark" onClick={onClose} />
              <PrimaryGradientButton title="Accept" onClick={onClaim} />
            </div>
            {onClaimToL1 && (
              <button
                type="button"
                className="zkm-btn-reset ww-claim-modal__alt"
                onClick={onClaimToL1}
              >
                Withdraw to Ethereum instead
              </button>
            )}
          </>
        )}
      </div>
    </Modal>
  )
}

/**
 * The claim's proving sheet (ULT-671 page 7): spinner + active stage, Cancel to background the
 * claim (proving can't be aborted — the rail toast keeps reporting it), and the don't-close
 * warning. No onClose: dismissal goes through Cancel so the collapse is deliberate.
 */
export function ClaimProvingModal({
  stage,
  onCancel,
}: {
  stage?: ClaimStage
  onCancel: () => void
}) {
  return (
    <Modal variant="create" label="Claiming payment">
      <div className="ww-create-modal__body ww-claim-proving">
        <div className="ww-claim-proving__status">
          <GradientSpinner size={48} />
          <span className="ww-claim-proving__label">
            {stage ? STAGE_LABEL[stage] : STAGE_LABEL.building}
          </span>
        </div>
        <div className="ww-claim-proving__cta">
          <PrimaryGradientButton title="Cancel" buttonStyle="dark" onClick={onCancel} />
          <span className="ww-claim-proving__warning">
            Don't close this screen,
            <br />
            your transaction may be lost
          </span>
        </div>
      </div>
    </Modal>
  )
}
