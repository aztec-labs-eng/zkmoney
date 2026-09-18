import { useEffect } from "react"
import { FRIENDS_FOR_FREE_TAG } from "../../lib/rewards/constants"
import { ActionRow, personIcon, windowIcon } from "../components/ActionRow"
import { Backdrop, GradientButton, LandingHeader } from "../components/Chrome"
import { ConfettiBurst } from "../components/ConfettiBurst"
import { TagCard } from "../components/TagCard"
import { pingOncePerVisit } from "../lib/metrics"
import { FREE_TAG_WINDOW_MS, freeTagWindowEndsAt } from "../registration/handoff"
import { buyTagHelper } from "../registration/registrationFee"
import { mountWalletBridge, openWalletHandoff } from "../registration/walletBridge"
import { useApp } from "../state/app"

/** "Sep 9, 10:47" — the deadline format the CLAIM UNTIL pill and the invite progress line share. */
export const deadlineFormat = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
})

/**
 * Tag Reserved: where a joined user lands and returns. The tag is held until the deadline pill's
 * date; the options card holds the two free routes (verify as a past user, invite friends) and the
 * gradient CTA buys the tag outright.
 */
export function Waitlist() {
  const { user, verifiedRoles, openFlow } = useApp()
  const { justJoined } = useApp()
  useEffect(() => {
    pingOncePerVisit("campaign_queue_viewed")
    mountWalletBridge()
  }, [])
  if (!user) return null

  // The local reservation hint knows the real deadline; a session restored without it (another
  // browser, cleared storage) still shows the pill, quoting the full hold from now. Follow-up:
  // read the true deadline from the session once the backend exposes it.
  const reservedUntil = freeTagWindowEndsAt(user.handle) ?? Date.now() + FREE_TAG_WINDOW_MS
  const friends = user.inviteCountGeneral + user.inviteCountShareOnX
  const zkVerified = verifiedRoles.includes("past-zk-user")

  return (
    <div className="lcw-screen lcw-waitlist">
      <Backdrop dim />
      {justJoined && <ConfettiBurst />}
      <LandingHeader />
      <main className="lcw-waitlist__content">
        <h1 className="lcw-waitlist__headline">You reserved</h1>
        <TagCard handle={user.handle} />
        <p className="lcw-waitlist__subhead">Earn it free, or buy it and get in today.</p>
        <div className="lcw-waitlist__earn">
          <div className="lcw-waitlist__earn-actions">
            <ActionRow
              title="Past zk.money user"
              subtext="Free tag · Get in today"
              status={
                zkVerified
                  ? { kind: "done", label: "Verified" }
                  : {
                      kind: "cta",
                      label: "Verify",
                      icon: windowIcon,
                      onClick: () => openFlow("verify-zk"),
                    }
              }
            />
            <hr className="lcw-waitlist__divider" />
            <ActionRow
              title="Claim tag for free"
              subtext={`Invite ${FRIENDS_FOR_FREE_TAG} friends · Get it when ${friends} of ${FRIENDS_FOR_FREE_TAG} joined`}
              status={{
                kind: "cta",
                label: "Invite",
                icon: personIcon,
                onClick: () => openFlow("invite"),
              }}
            />
          </div>
          <div className="lcw-waitlist__or">
            <span>or</span>
          </div>
          {/* One layout: always the Buy CTA. A verified user still gets the earned-route hints on
              the hand-off; the wallet quotes the real amounts either way. */}
          <GradientButton
            className="lcw-waitlist__instant"
            onClick={() => openWalletHandoff(user.handle, zkVerified)}
          >
            Buy tag, get in today
          </GradientButton>
          {buyTagHelper() && <p className="lcw-waitlist__buy-helper">{buyTagHelper()}</p>}
          <button className="lcw-waitlist__remind" onClick={() => openFlow("notifications")}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
              <path d="M20 17h2v2H2v-2h2v-7a8 8 0 1 1 16 0v7Zm-2 0v-7a6 6 0 1 0-12 0v7h12Zm-9 4h6v2H9v-2Z" />
            </svg>
            Remind me before my reservation ends
          </button>
          <p className="lcw-claim-until">
            <span className="lcw-status__dot" />
            <span className="lcw-claim-until__label">CLAIM UNTIL</span>
            <span className="lcw-claim-until__value">{deadlineFormat.format(reservedUntil)}</span>
          </p>
        </div>
      </main>
    </div>
  )
}
