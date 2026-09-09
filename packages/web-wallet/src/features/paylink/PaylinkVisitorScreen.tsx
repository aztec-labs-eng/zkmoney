import { useEffect, useState } from "react"
import { Icon, PrimaryGradientButton, Spinner } from "@obsidion/web-ds"
import { fireEvent } from "../../lib/analytics"
import { shortAddr } from "../../ui/format"
import { withdrawalStatus } from "../../ui/screens/WithdrawalDetailModal"
import { InvitationChrome } from "../onboarding/InvitationChrome"
import { OnboardingScreen } from "../onboarding/OnboardingScreen"
import { stashClaimLink } from "./claimStash"
import { ClaimToL1Modal } from "./ClaimToL1Modal"
import { cashOutLink, planCashOutSwap } from "./paylinkExit"
import { useLinkVoucher, useLinkWithdrawal } from "./usePaylinkDeps"
import type { PaymentLink } from "./types"

/**
 * `/link#…` for a visitor with no account. A link whose escrow holds a voucher offers two ways to
 * take the money — an account here, or a withdrawal to Ethereum the link itself pays for — and asks
 * which before either. Without a voucher the only way through is signup, so the page opens on it,
 * and the stashed fragment reopens as the claim prompt once that lands.
 *
 * Both choices stay visible while funding is checked; withdrawal enables once the read succeeds
 * and the signer connects. A failed check offers retry instead of silently selecting signup.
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
  const { uses, deps, error, retry } = useLinkVoucher(link, { enabled: statusSettled })
  const withdrawal = useLinkWithdrawal(link)
  const [signup, setSignup] = useState(false)
  const [cashOut, setCashOut] = useState(false)

  useEffect(() => {
    stashClaimLink(link.fragment)
  }, [link.fragment])

  const known = uses !== undefined
  const canCashOut = !!uses && uses > 0
  // A submitting record appears before cashOutLink settles. Keep the open modal mounted until
  // it finishes tracking the attempt and closes, even if the record or voucher has refreshed.
  const choosing = cashOut || (!withdrawal && !signup && (!known || canCashOut))

  // A claimed link can be this browser's own cash-out; show its withdrawal status.
  const summary = (
    <>
      <span className="ww-invite-modal-badge">
        <Icon name="link" size={32} color="#fff" />
      </span>
      <div className="ww-paylink-summary">
        <span className="ww-paylink-summary__label">
          {withdrawal ? "You withdrew" : "Someone sent you"}
        </span>
        {link.amount && <span className="ww-paylink-summary__amount">${link.amount}</span>}
        {link.flavor === "email" && link.email && !withdrawal && (
          <span className="ww-paylink-summary__note">Locked to {link.email}</span>
        )}
      </div>
      {(known || link.status === "claimed" || withdrawal) && (
        <p className="ww-paylink-summary__caption">
          {withdrawal
            ? `${withdrawalStatus(withdrawal).label} — to ${shortAddr(withdrawal.recipient)}`
            : link.status === "claimed"
            ? "Someone already claimed these funds — this link can't be claimed again."
            : canCashOut
            ? "Take it however suits you. Both are free."
            : "Sign up to zk.money to receive your payment"}
        </p>
      )}
    </>
  )

  if (withdrawal && !cashOut) {
    return (
      <InvitationChrome>
        <div className="ww-invite__content ww-invite__content--landing">
          {summary}
          <p className="ww-invite-modal-foot">
            Ethereum releases the funds on its own — there is nothing left for you to do here.
          </p>
        </div>
      </InvitationChrome>
    )
  }

  if (choosing) {
    return (
      <InvitationChrome>
        <div className="ww-invite__content ww-invite__content--landing">
          {summary}
          {!known && !error && (
            <span style={{ display: "flex", justifyContent: "center", padding: "12px 0" }}>
              <Spinner size={20} />
            </span>
          )}
          <PrimaryGradientButton
            title="Receive in zk.money"
            onClick={() => {
              fireEvent("paylink_visitor_chose", { choice: "account" })
              setSignup(true)
            }}
          />
          <PrimaryGradientButton
            title="Withdraw to Ethereum"
            buttonStyle="dark"
            isDisabled={!known || !canCashOut || !deps}
            onClick={() => {
              fireEvent("paylink_visitor_chose", { choice: "ethereum" })
              setCashOut(true)
            }}
          />
          {error && (
            <>
              <p role="alert">{error}</p>
              <PrimaryGradientButton title="Try again" buttonStyle="dark" onClick={retry} />
            </>
          )}
          {!known && !error && <p role="status">Checking Ethereum withdrawal availability…</p>}
          {canCashOut && !deps && <p role="status">Connecting to enable withdrawal…</p>}
          <p className="ww-invite-modal-foot">
            Keep it private in a zk.money account, or send it straight to an Ethereum address
            without signing up.
          </p>
        </div>
        {cashOut && deps && (
          <ClaimToL1Modal
            link={link}
            ready={true}
            onClose={() => setCashOut(false)}
            // No passkey in this flow, so the signing hand-off never fires; the modal closes when
            // the burn resolves and the page behind it carries the withdrawal from there.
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
            planSwap={(recipient, receiveAsset, quote) =>
              planCashOutSwap(deps, link.fragment, recipient, receiveAsset, quote)
            }
          />
        )}
      </InvitationChrome>
    )
  }

  return (
    <InvitationChrome>
      <OnboardingScreen embedded inviteHeader={summary} />
    </InvitationChrome>
  )
}
