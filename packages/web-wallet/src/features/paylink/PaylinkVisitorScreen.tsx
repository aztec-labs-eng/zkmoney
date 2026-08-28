import { useEffect } from "react"
import { Icon } from "@obsidion/web-ds"
import { InvitationChrome } from "../onboarding/InvitationChrome"
import { OnboardingScreen } from "../onboarding/OnboardingScreen"
import { stashClaimLink } from "./claimStash"
import type { PaymentLink } from "./types"

/**
 * `/link#…` for a visitor with no account: the amount on the invitation page, above the signup
 * step. Signup lands on Home, where the stashed fragment reopens as the claim prompt.
 */
export function PaylinkVisitorScreen({ link }: { link: PaymentLink }) {
  useEffect(() => {
    stashClaimLink(link.fragment)
  }, [link.fragment])
  return (
    <InvitationChrome>
      <OnboardingScreen
        embedded
        inviteHeader={
          <>
            <span className="ww-invite-modal-badge">
              <Icon name="link" size={32} color="#fff" />
            </span>
            <div className="ww-paylink-summary">
              <span className="ww-paylink-summary__label">Someone sent you</span>
              <span className="ww-paylink-summary__amount">${link.amount}</span>
              {link.flavor === "email" && link.email && (
                <span className="ww-paylink-summary__note">Locked to {link.email}</span>
              )}
            </div>
            <p className="ww-paylink-summary__caption">
              {link.status === "claimed"
                ? "Someone already claimed these funds — this link can't be claimed again."
                : "Sign up to zk.money to receive your payment"}
            </p>
          </>
        }
      />
    </InvitationChrome>
  )
}
