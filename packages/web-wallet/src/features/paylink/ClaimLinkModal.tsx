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
import { useUserFlowActive } from "../provingGate"
import { formatClaimCountdown } from "./claimWindow"
import type { CreateStage, PaymentLink } from "./types"
import type { EmailClaimStage } from "./emailClaim"

export type ClaimStage = CreateStage | EmailClaimStage

/** The beats the claim sheet holds the user for; the sheet is gone before the claim proves. */
export type ClaimBeat = EmailClaimStage | "building" | "signing"

const BEAT_LABEL: Record<ClaimBeat, string> = {
  "signing-in": "Signing in with Google...",
  "proving-jwt": "Proving your email — this can take a minute",
  "building": "Preparing transaction...",
  "signing": "Confirm with passkey...",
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
  /** Open the external-wallet claim sheet instead of claiming into the wallet. */
  onClaimToL1?: () => void
}) {
  const config = getConfig()
  const claimed = link.status === "claimed"
  const busy = useUserFlowActive()
  return (
    <Modal variant="create" label="Claim your payment" onClose={onClose}>
      <div className="ww-create-modal__body">
        <div className="ww-claim-modal__head">
          <StatusBadge
            label={claimed ? "Claimed" : "Unclaimed"}
            badgeStyle={claimed ? "pending" : "awaitingClaim"}
          />
          {link.amount && <span className="ww-claim-modal__amount">${link.amount}</span>}
          <div className="ww-claim-modal__copy">
            <span className="ww-claim-modal__title">Claim your payment</span>
            <span className="ww-claim-modal__sub">
              {claimed
                ? "Someone already claimed these funds — this link can't be claimed again."
                : link.flavor === "email"
                ? `Confirm ${link.email ?? "your email"} to securely receive funds in your account`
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
              <button
                type="button"
                className="zkm-btn-reset ww-claim-modal__alt"
                onClick={onClaimToL1}
              >
                Claim to an external wallet instead
              </button>
            )}
            <button
              type="button"
              className="zkm-btn-reset zkm-pressable ww-brand-claim-btn"
              disabled={busy}
              onClick={onClaim}
            >
              <img src={googleLogo} alt="" width={20} height={20} />
              Claim with Google
            </button>
            <span className="ww-claim-modal__or">or</span>
            <button
              type="button"
              className="zkm-btn-reset zkm-pressable ww-brand-claim-btn"
              disabled={busy}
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
              <PrimaryGradientButton
                title={busy ? "Another transaction in progress…" : "Accept"}
                isDisabled={busy}
                onClick={onClaim}
              />
            </div>
            {onClaimToL1 && (
              <button
                type="button"
                className="zkm-btn-reset ww-claim-modal__alt"
                onClick={onClaimToL1}
              >
                Claim to an external wallet instead
              </button>
            )}
          </>
        )}
      </div>
    </Modal>
  )
}

/**
 * The claim sheet for the beats that need the user present (ULT-671 page 7): spinner + active
 * beat + the don't-close warning. useClaimLinkFlow closes it when the passkey ceremony ends and
 * the notification row carries the proof from there. Sign-in is the one beat with an exit: nothing
 * is committed until the token arrives, so `onCancel` offers Cancel there. From the prove on there
 * is no close control, which is what the warning is about.
 */
export function ClaimProvingModal({ beat, onCancel }: { beat?: ClaimBeat; onCancel?: () => void }) {
  return (
    <Modal variant="create" label="Claiming payment">
      <div className="ww-create-modal__body ww-claim-proving">
        <div className="ww-claim-proving__status">
          <GradientSpinner size={48} />
          <span className="ww-claim-proving__label">{BEAT_LABEL[beat ?? "building"]}</span>
        </div>
        {onCancel ? (
          <div className="ww-claim-proving__exit">
            <span className="ww-claim-modal__sub">
              Finish signing in in the Google window. If you closed it, cancel and try again.
            </span>
            <button type="button" className="zkm-btn-reset ww-claim-modal__alt" onClick={onCancel}>
              Cancel
            </button>
          </div>
        ) : (
          <span className="ww-claim-proving__warning">
            Don't close this screen,
            <br />
            your transaction may be lost
          </span>
        )}
      </div>
    </Modal>
  )
}
