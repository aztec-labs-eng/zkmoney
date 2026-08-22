import { useEffect, useMemo, useState } from "react"
import { useAztecContext, useContractServiceContext } from "@obsidion/front-core"
import {
  ConfirmationSheetDetailRow,
  DoubleCheckIcon,
  Icon,
  PrimaryGradientButton,
  StatusBadge,
} from "@obsidion/web-ds"
import { decodePaylinkInline, EmailMismatchError } from "@obsidion/sdk"
import appleLogo from "../../assets/paylink/apple-logo.png"
import googleLogo from "../../assets/paylink/google-logo.png"
import { getConfig } from "../../config/env"
import { showErrorModal, showReportableError } from "../../errors/errorModal"
import { failureCode, fireEvent } from "../../lib/analytics"
import { l2TxUrl } from "../../lib/explorer"
import { shortAddr } from "../../ui/format"
import { Modal } from "../../ui/Modal"
import { StageProgress } from "../../ui/StageProgress"
import type { CreateStage, PaymentLink } from "./types"
import { obtainEmailClaimProof, type EmailClaimStage } from "./emailClaim"
import { claimSponsoredLink, decodeLink, viewLink, type ViewLinkDeps } from "./sponsoredPaylink"
import { usePaylinkDeps } from "./usePaylinkDeps"

type ClaimStage = CreateStage | EmailClaimStage

const CLAIM_STAGES: { key: ClaimStage; label: string }[] = [
  { key: "building", label: "Reconstructing the link's escrow" },
  { key: "proving", label: "Proving — this can take a minute" },
  { key: "submitting", label: "Submitting to the network" },
]

const EMAIL_CLAIM_STAGES: { key: ClaimStage; label: string }[] = [
  { key: "signing-in", label: "Signing in with Google" },
  { key: "proving-jwt", label: "Proving your email — this can take a minute" },
  ...CLAIM_STAGES,
]

/**
 * Claim sheet for an inbound paylink, shown over Home (ULT-671 page 6). Direct flavor offers
 * Decline / Accept; email flavor offers Claim with Google (the zkJWT path) and a Claim with Apple
 * stub. Declining only dismisses the prompt — the link stays claimable from its URL.
 */
export function ClaimLinkModal({ fragment, onDone }: { fragment: string; onDone: () => void }) {
  const { obsidionWallet } = useAztecContext()
  const { contractService } = useContractServiceContext()
  const claimDeps = usePaylinkDeps()

  const [link, setLink] = useState<PaymentLink | null>(() => {
    try {
      return decodeLink(fragment)
    } catch {
      return null
    }
  })
  const [phase, setPhase] = useState<"view" | "claiming" | "claimed">("view")
  const [stage, setStage] = useState<ClaimStage>()

  const statusDeps: ViewLinkDeps | undefined = useMemo(
    () =>
      obsidionWallet && contractService ? { wallet: obsidionWallet, contractService } : undefined,
    [obsidionWallet, contractService],
  )

  // A fragment that doesn't decode has nothing to prompt for.
  useEffect(() => {
    if (!link) onDone()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [link])

  useEffect(() => {
    if (!statusDeps) return
    let cancelled = false
    viewLink(statusDeps, fragment)
      .then((l) => !cancelled && setLink(l))
      .catch((e: unknown) => {
        if (cancelled) return
        showReportableError(e, "paylink:status", {
          message: `Could not check the link's status: ${
            e instanceof Error ? e.message : String(e)
          }`,
        })
      })
    return () => {
      cancelled = true
    }
  }, [statusDeps, fragment])

  const claim = async () => {
    if (!claimDeps) {
      showReportableError(
        new Error("The wallet is still loading — try again in a moment"),
        "paylink:claim",
      )
      return
    }
    const isEmail = link?.flavor === "email"
    setPhase("claiming")
    try {
      let zkProof
      if (isEmail) {
        const params = decodePaylinkInline(fragment)
        zkProof = await obtainEmailClaimProof(
          claimDeps.account.getAddress(),
          { ...params, email: params.email ?? link?.email },
          setStage,
        )
      }
      await claimSponsoredLink(claimDeps, fragment, setStage, zkProof)
      setPhase("claimed")
      setLink((l) => (l ? { ...l, status: "claimed" } : l))
    } catch (e) {
      if (e instanceof EmailMismatchError) {
        showErrorModal({ title: "Email mismatch", message: e.message, context: "paylink:claim" })
      } else {
        showReportableError(e, "paylink:claim")
        fireEvent("action_failed", { action: "paylink:claim", code: failureCode(e) })
      }
      setPhase("view")
    }
  }

  const claimWithApple = () => {
    showErrorModal({
      title: "Not available yet",
      message: "Claiming with Apple is coming soon — use Google for now.",
      context: "paylink:claim",
    })
  }

  if (!link) return null

  if (phase === "claiming") {
    return (
      <Modal variant="create">
        <div className="ww-create-modal__body">
          <StageProgress
            stages={link.flavor === "email" ? EMAIL_CLAIM_STAGES : CLAIM_STAGES}
            activeKey={stage}
          />
        </div>
      </Modal>
    )
  }

  const config = getConfig()
  const claimedByUs = phase === "claimed"
  const claimed = claimedByUs || link.status === "claimed"
  return (
    <Modal variant="create" onClose={onDone}>
      <div className="ww-create-modal__body">
        <div className="ww-claim-modal__head">
          {claimedByUs ? (
            <DoubleCheckIcon size={40} />
          ) : (
            <StatusBadge
              label={claimed ? "Claimed" : "Unclaimed"}
              badgeStyle={claimed ? "pending" : "awaitingClaim"}
            />
          )}
          <span className="ww-claim-modal__amount">${link.amount}</span>
          <div className="ww-claim-modal__copy">
            <span className="ww-claim-modal__title">
              {claimedByUs ? "Payment claimed" : "Claim your payment"}
            </span>
            <span className="ww-claim-modal__sub">
              {claimedByUs
                ? "Claimed to your account"
                : claimed
                ? "Someone already claimed these funds — this link can't be claimed again."
                : link.flavor === "email"
                ? "Confirm your email to securely receive funds in your account"
                : "Accept to receive money in your account"}
            </span>
          </div>
        </div>

        <div className="ww-review-card">
          <ConfirmationSheetDetailRow label="Date" value="--" />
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
          <PrimaryGradientButton title="Go to wallet" buttonStyle="dark" onClick={onDone} />
        ) : link.flavor === "email" ? (
          <div className="ww-claim-modal__brand-actions">
            <button
              type="button"
              className="zkm-btn-reset zkm-pressable ww-brand-claim-btn"
              onClick={() => void claim()}
            >
              <img src={googleLogo} alt="" width={20} height={20} />
              Claim with Google
            </button>
            <span className="ww-claim-modal__or">or</span>
            <button
              type="button"
              className="zkm-btn-reset zkm-pressable ww-brand-claim-btn"
              onClick={claimWithApple}
            >
              <img src={appleLogo} alt="" width={16} height={20} />
              Claim with Apple
            </button>
          </div>
        ) : (
          <div className="ww-claim-modal__actions">
            <PrimaryGradientButton title="Decline" buttonStyle="dark" onClick={onDone} />
            <PrimaryGradientButton title="Accept" onClick={() => void claim()} />
          </div>
        )}
      </div>
    </Modal>
  )
}
