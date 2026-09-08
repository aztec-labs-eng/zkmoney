import { useEffect, useState } from "react"
import { Icon, PrimaryGradientButton, Spinner } from "@obsidion/web-ds"
import { fireEvent } from "../../lib/analytics"
import { shortAddr } from "../../ui/format"
import { withdrawalStatus } from "../../ui/screens/WithdrawalDetailModal"
import { InvitationChrome } from "../onboarding/InvitationChrome"
import { OnboardingScreen } from "../onboarding/OnboardingScreen"
import { stashClaimLink } from "./claimStash"
import { ClaimToL1Modal } from "./ClaimToL1Modal"
import { cashOutLink } from "./paylinkExit"
import { useLinkVoucher, useLinkWithdrawal } from "./usePaylinkDeps"
import type { PaymentLink } from "./types"

/**
 * `/link#…` for a visitor with no account. A link whose escrow holds a voucher offers two ways to
 * take the money — an account here, or a withdrawal to Ethereum the link itself pays for — and asks
 * which before either. Without a voucher the only way through is signup, so the page opens on it,
 * and the stashed fragment reopens as the claim prompt once that lands.
 *
 * The choice is a chain read, so the amount lands first and the buttons follow. Rendering the
 * signup form in the meantime would either take the choice away or pull a half-typed tag out from
 * under whoever was answering it.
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
  const { uses, deps } = useLinkVoucher(link, { enabled: statusSettled })
  const withdrawal = useLinkWithdrawal(link)
  const [signup, setSignup] = useState(false)
  const [cashOut, setCashOut] = useState(false)

  useEffect(() => {
    stashClaimLink(link.fragment)
  }, [link.fragment])

  const known = uses !== undefined
  const canCashOut = !!uses && uses > 0
  // A link this browser cashed out reads as claimed on chain. Saying so plainly is the difference
  // between "your money is on its way" and "someone else took it".
  const choosing = !withdrawal && !signup && (!known || canCashOut)

  const summary = (
    <>
      <span className="ww-invite-modal-badge">
        <Icon name="link" size={32} color="#fff" />
      </span>
      <div className="ww-paylink-summary">
        <span className="ww-paylink-summary__label">
          {withdrawal ? "You withdrew" : "Someone sent you"}
        </span>
        <span className="ww-paylink-summary__amount">${link.amount}</span>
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

  if (withdrawal) {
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
          {!known ? (
            <span style={{ display: "flex", justifyContent: "center", padding: "12px 0" }}>
              <Spinner size={20} />
            </span>
          ) : (
            <>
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
                isDisabled={!deps}
                onClick={() => {
                  fireEvent("paylink_visitor_chose", { choice: "ethereum" })
                  setCashOut(true)
                }}
              />
              <p className="ww-invite-modal-foot">
                Keep it private in a zk.money account, or send it straight to an Ethereum address
                without signing up.
              </p>
            </>
          )}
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
              )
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
