import { useEffect, useState } from "react"
import { useNavigate } from "react-router-dom"
import { formatUnits } from "viem"
import { DEFAULT_DECIMALS, WITHDRAW_PROCESSOR_TIP } from "@obsidion/core/constants"
import { Icon, PrimaryGradientButton, Spinner } from "@obsidion/web-ds"
import { currentFpcFundingCut } from "../fees/fpcFundingCut"
import { fireEvent } from "../../lib/analytics"
import { shortAddr, usdFigure } from "../../ui/format"
import { withdrawalStatus } from "../../ui/screens/WithdrawalDetailModal"
import { InvitationChrome } from "../onboarding/InvitationChrome"
import { OnboardingScreen } from "../onboarding/OnboardingScreen"
import { stashClaimLink } from "./claimStash"
import { ClaimProgressModal } from "./ClaimProgressModal"
import { ClaimToL1Modal } from "./ClaimToL1Modal"
import { cashOutLink, planCashOutSwap } from "./paylinkExit"
import { useLinkVoucher, useLinkWithdrawal } from "./usePaylinkDeps"
import type { PaymentLink } from "./types"

/**
 * `/link#…` for a visitor with no account. A link whose escrow holds a voucher offers two ways to
 * take the money — an account here, or a claim to an external Ethereum wallet the link itself pays
 * for — and asks which before either. Without a voucher the only way through is signup, so the page
 * opens on it, and the stashed fragment reopens as the claim prompt once that lands.
 *
 * Both choices stay visible while funding is checked; the external claim enables once the read
 * succeeds and the signer connects. A failed check offers retry instead of silently selecting signup.
 */
export function PaylinkVisitorScreen({
  link,
  statusSettled = true,
}: {
  link: PaymentLink
  /** The page's status read is over. The voucher read registers the same escrow, and a PXE
   *  cannot take two registrations of one contract at once; held until the first is done. */
  statusSettled?: boolean
}) {
  const navigate = useNavigate()
  const { uses, deps, error, retry } = useLinkVoucher(link, { enabled: statusSettled })
  const withdrawal = useLinkWithdrawal(link)
  const [signup, setSignup] = useState(false)
  // "Receive to zk.money" asks first whether an account exists: most recipients who have one are on
  // a device that does not know it, and the signup form buried the way in. Without a voucher this
  // step is the landing, since signing up or in is the only way through.
  const [receiving, setReceiving] = useState(false)
  const [cashOut, setCashOut] = useState(false)
  const [progressOpen, setProgressOpen] = useState(true)
  // An external claim pays the processor tip and the portal's cut. The figure waits on the cut.
  const [feeDisplay, setFeeDisplay] = useState<string>()

  useEffect(() => {
    let live = true
    void currentFpcFundingCut()
      .then((cut) => {
        if (live)
          setFeeDisplay(usdFigure(formatUnits(WITHDRAW_PROCESSOR_TIP + cut, DEFAULT_DECIMALS)))
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [])

  useEffect(() => {
    stashClaimLink(link.fragment)
  }, [link.fragment])

  const known = uses !== undefined
  const canCashOut = !!uses && uses > 0
  // The burn seeds its record before it mines; the sheet that started it stays up until it resolves.
  const tracking = withdrawal && !cashOut
  // A link this browser cashed out reads as claimed on chain. Saying so plainly is the difference
  // between "your money is on its way" and "someone else took it".
  const choosing = !tracking && !signup && !receiving && (!known || canCashOut || cashOut)

  const startSignup = () => {
    fireEvent("paylink_visitor_chose", { choice: "account" })
    setCashOut(false)
    setReceiving(true)
  }

  const summary = (
    <>
      <span className="ww-invite-modal-badge">
        <Icon name="link" size={32} color="#fff" />
      </span>
      <div className="ww-paylink-summary">
        <span className="ww-paylink-summary__label">
          {tracking ? "You withdrew" : link.status === "claimed" ? "This link has been used" : "Someone sent you"}
        </span>
        {link.amount && <span className="ww-paylink-summary__amount">${link.amount}</span>}
        {link.memo && <span className="ww-paylink-summary__note">{link.memo}</span>}
      </div>
      {link.flavor === "email" && link.email && !tracking && (
        <span className="ww-paylink-summary__pill">
          EMAIL <b>{link.email}</b>
        </span>
      )}
      {(tracking || link.status === "claimed" || (known && !canCashOut)) && (
        <p className="ww-paylink-summary__caption">
          {tracking
            ? `${withdrawalStatus(withdrawal).label} — to ${shortAddr(withdrawal.recipient)}`
            : link.status === "claimed"
            ? "It was claimed, or the sender cancelled it. Either way it can't be claimed again."
            : "Log in or sign up to zk.money to receive your payment"}
        </p>
      )}
    </>
  )

  // A spent link has nothing to offer: the message is the whole page.
  if (link.status === "claimed") {
    return (
      <InvitationChrome>
        <div className="ww-invite__content ww-invite__content--landing">{summary}</div>
      </InvitationChrome>
    )
  }

  if (tracking) {
    return (
      <InvitationChrome>
        <div className="ww-invite__content ww-invite__content--landing">
          {summary}
          <p className="ww-invite-modal-foot">
            Ethereum releases the funds on its own — there is nothing left for you to do here.
          </p>
        </div>
        {progressOpen && (
          <ClaimProgressModal
            record={withdrawal}
            memo={link.memo}
            onClose={() => setProgressOpen(false)}
          />
        )}
      </InvitationChrome>
    )
  }

  if (choosing) {
    const externalCaption = error
      ? "Couldn't check availability."
      : !known
      ? "Checking availability…"
      : !deps
      ? "Connecting…"
      : feeDisplay
      ? `Slower and pays a ${feeDisplay} fee. Public onchain payment.`
      : "Slower and pays a network fee. Public onchain payment."
    return (
      <InvitationChrome>
        <div className="ww-invite__content ww-invite__content--landing">
          {summary}
          <p className="ww-paylink-summary__caption">Choose how to receive payment</p>
          <div className="ww-paymethods">
            <button
              type="button"
              className="zkm-btn-reset zkm-pressable ww-deposit__connect ww-paymethod ww-paymethod--best"
              onClick={startSignup}
            >
              <span className="ww-paymethod__flag">
                <span>Free</span>
              </span>
              <span className="ww-deposit__connect-icon">
                <Icon name="lock-shield" size={24} color="#fff" />
              </span>
              <span className="ww-deposit__connect-text">
                <b>Receive to zk.money</b>
                <span>Free and instant. Your balance stays private.</span>
              </span>
              <Icon name="chevron-right" size={16} color="var(--text-secondary)" />
            </button>
            <button
              type="button"
              className="zkm-btn-reset zkm-pressable ww-deposit__connect ww-paymethod"
              disabled={!known || !canCashOut || !deps}
              onClick={() => {
                fireEvent("paylink_visitor_chose", { choice: "ethereum" })
                setCashOut(true)
              }}
            >
              <span className="ww-deposit__connect-icon">
                <Icon name="wallet" size={24} color="#fff" />
              </span>
              <span className="ww-deposit__connect-text">
                <b>Claim to an Ethereum wallet</b>
                <span>{externalCaption}</span>
              </span>
              {!known && !error ? (
                <Spinner size={16} />
              ) : (
                <Icon name="chevron-right" size={16} color="var(--text-secondary)" />
              )}
            </button>
          </div>
          {error && (
            <>
              <p className="ww-invite-modal-error" role="alert">
                {error}
              </p>
              <PrimaryGradientButton title="Try again" buttonStyle="dark" onClick={retry} />
            </>
          )}
          <p className="ww-invite-modal-foot">
            Already have an account?{" "}
            <button
              type="button"
              className="zkm-btn-reset ww-invite__link"
              onClick={() => navigate("/enter")}
            >
              Show passkeys
            </button>
          </p>
        </div>
        {cashOut && deps && (
          <ClaimToL1Modal
            link={link}
            ready={true}
            onClose={() => setCashOut(false)}
            // No passkey in this flow, so the signing hand-off never fires; the modal closes when
            // the burn resolves and the progress sheet carries the withdrawal from there.
            onHandOff={() => setCashOut(false)}
            onConfirm={(choice, onStage) =>
              cashOutLink(
                { ...deps, screener: choice.screener },
                link.fragment,
                choice.recipient,
                onStage,
                choice.receiveAsset,
                choice.quote,
                choice.zkProof,
                choice.swap,
              )
            }
            planSwap={(recipient, receiveAsset, quote, amount) =>
              planCashOutSwap(deps, link.fragment, amount, recipient, receiveAsset, quote)
            }
            onClaimInstead={startSignup}
          />
        )}
      </InvitationChrome>
    )
  }

  if (!signup) {
    return (
      <InvitationChrome>
        <div className="ww-invite__content ww-invite__content--landing">
          {summary}
          {canCashOut && <p className="ww-paylink-summary__caption">Receive to zk.money</p>}
          <div className="ww-claim-modal__actions">
            <PrimaryGradientButton title="Log in" onClick={() => navigate("/enter")} />
            <PrimaryGradientButton
              title="Create account"
              buttonStyle="dark"
              onClick={() => setSignup(true)}
            />
          </div>
          {canCashOut && (
            <p className="ww-invite-modal-foot">
              <button
                type="button"
                className="zkm-btn-reset ww-invite__link"
                onClick={() => setReceiving(false)}
              >
                Back to payment options
              </button>
            </p>
          )}
        </div>
      </InvitationChrome>
    )
  }

  return (
    <InvitationChrome>
      <OnboardingScreen embedded inviteHeader={summary} />
      {canCashOut && (
        <p className="ww-invite-modal-foot">
          <button
            type="button"
            className="zkm-btn-reset ww-invite__link"
            onClick={() => setSignup(false)}
          >
            Back
          </button>
        </p>
      )}
    </InvitationChrome>
  )
}
