import { useEffect, useState } from "react"
import iconBell from "../assets/icon-bell.svg"
import { FRIENDS_FOR_FREE_TAG } from "../../lib/rewards/constants"
import { ActionRow, walletLineIcon, xLineIcon } from "../components/ActionRow"
import { Backdrop, GradientButton, LandingHeader } from "../components/Chrome"
import { ConfettiBurst } from "../components/ConfettiBurst"
import { TagCard } from "../components/TagCard"
import { SwitchTagLink } from "../components/SwitchTagLink"
import { pingOncePerVisit } from "../lib/metrics"
import { FREE_TAG_WINDOW_MS, freeTagWindowEndsAt } from "../registration/handoff"
import { buyTagHelper, registrationKind } from "../registration/registrationFee"
import { openWalletHandoff, prepareWalletHandoff } from "../registration/walletHandoff"
import { walletStartedHere } from "../registration/walletPresence"
import { takeRemindersIntent } from "../reminders"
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
  const { user, friendsReserved, verifiedRoles, tagEarned, openFlow, justJoined } = useApp()
  const [tipSuppressed, setTipSuppressed] = useState(false)
  useEffect(() => {
    pingOncePerVisit("campaign_queue_viewed")
    void prepareWalletHandoff()
  }, [])
  // The unsubscribe page's "turn them on now" opens the reminder options once the reservation shows.
  const signedIn = user !== null
  useEffect(() => {
    if (signedIn && takeRemindersIntent()) openFlow("notifications")
  }, [signedIn, openFlow])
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
  const zkVerified = verifiedRoles.includes("past-zk-user")
  // Either route earns the tag; both still owe the activation deposit, so the CTA stays. A user
  // who already started in this browser's wallet buys there: the CTA only returns to it.
  const inWallet = walletStartedHere()
  const helper = inWallet ? null : buyTagHelper(registrationKind(tagEarned))

  return (
    <div className="lcw-screen lcw-waitlist">
      <Backdrop dim />
      {justJoined && <ConfettiBurst />}
      <LandingHeader />
      <main className="lcw-waitlist__content">
        <div className="lcw-waitlist__heading">
          <h1 className="lcw-waitlist__headline">Tag reserved</h1>
          <p className="lcw-waitlist__subhead">
            Your wallet is ready. Add funds whenever you like.
          </p>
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
            <ActionRow
              title="Share on socials"
              subtext={`Share for a free tag · ${friendsReserved} of ${FRIENDS_FOR_FREE_TAG} ${
                FRIENDS_FOR_FREE_TAG === 1 ? "referral" : "referrals"
              }`}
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
          {/* One layout: always the wallet CTA. The wallet opens on the reservation and asks for
              the activation deposit from Home; the hand-off carries the route it was earned on. */}
          <GradientButton
            className="lcw-waitlist__instant"
            onClick={() => {
              openWalletHandoff(user.handle, tagEarned, {
                trigger: "click",
                account: "new",
                screen: "tag_reserved",
                kind: registrationKind(tagEarned),
              })
            }}
          >
            {inWallet ? "Open wallet" : "Open your wallet"}
          </GradientButton>
          {helper && <p className="lcw-waitlist__buy-helper">{helper}</p>}
        </div>
        <SwitchTagLink screen="tag_reserved" />
      </main>
    </div>
  )
}
