import { useEffect, useState } from "react"
import iconBell from "../assets/icon-bell.svg"
import { FRIENDS_FOR_FREE_TAG } from "../../lib/rewards/constants"
import { ActionRow, walletLineIcon, xLineIcon } from "../components/ActionRow"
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
  const [tipSuppressed, setTipSuppressed] = useState(false)
  useEffect(() => {
    pingOncePerVisit("campaign_queue_viewed")
    mountWalletBridge()
  }, [])
  // Escape hides the tooltip even when the pill is only hovered, not focused.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setTipSuppressed(true)
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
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
        <div className="lcw-waitlist__heading">
          <h1 className="lcw-waitlist__headline">Tag reserved</h1>
          <p className="lcw-waitlist__subhead">Earn it free, or buy it and get in today</p>
        </div>
        <TagCard
          handle={user.handle}
          friendsNeeded={FRIENDS_FOR_FREE_TAG}
          onShare={() => openFlow("invite")}
        />
        {/* Also the one entry point to the reminder options. The tooltip is hover/focus-driven in
            CSS (none on touch, where hover never matches); Escape suppresses it until the pointer
            leaves. */}
        <button
          className={"lcw-claim-until" + (tipSuppressed ? " lcw-claim-until--tip-off" : "")}
          aria-label="Remind me before my reservation ends"
          onClick={() => openFlow("notifications")}
          onMouseLeave={() => setTipSuppressed(false)}
          onBlur={() => setTipSuppressed(false)}
        >
          <img src={iconBell} alt="" width={14} height={14} />
          <span className="lcw-claim-until__dot" />
          <span className="lcw-claim-until__label">CLAIM TAG BEFORE</span>
          <span className="lcw-claim-until__value">{deadlineFormat.format(reservedUntil)}</span>
          <span className="lcw-tooltip" role="tooltip" aria-hidden>
            Remind me before my reservation ends
          </span>
        </button>
        <p className="lcw-waitlist__earn-heading">Claim a free tag</p>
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
                      icon: walletLineIcon,
                      onClick: () => openFlow("verify-zk"),
                    }
              }
            />
            <hr className="lcw-waitlist__divider" />
            {/* Where this CTA lands (the invite sheet vs. the X intent directly) is an open design
                question; it keeps the invite sheet, row 2's previous target, until design answers. */}
            <ActionRow
              title="Share on socials"
              subtext={`Signup ${FRIENDS_FOR_FREE_TAG} friends for a free tag · ${friends} of ${FRIENDS_FOR_FREE_TAG} joined`}
              status={{
                kind: "cta",
                label: "Share on",
                icon: xLineIcon,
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
            Buy your tag
          </GradientButton>
          {buyTagHelper() && <p className="lcw-waitlist__buy-helper">{buyTagHelper()}</p>}
        </div>
      </main>
    </div>
  )
}
