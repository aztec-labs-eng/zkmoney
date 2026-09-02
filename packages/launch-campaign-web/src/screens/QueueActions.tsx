import { useEffect } from "react"
import iconRowAztec from "../assets/icon-row-aztec.svg"
import iconRowInvite from "../assets/icon-row-invite.svg"
import iconRowShare from "../assets/icon-row-share.svg"
import { ActionRow, depositIcon, shareBoxIcon, walletIcon } from "../components/ActionRow"
import { Backdrop, UserHeader, XGlyph } from "../components/Chrome"
import { pingOncePerVisit } from "../lib/metrics"
import { walletHandoffUrl } from "../registration/handoff"
import { depositAmountLabel } from "../registration/registrationFee"
import { useApp } from "../state/app"

/** Screen 3, still on the waitlist: queue position, the queue-jump actions, then the one
 * self-serve way off it. The other way off is the next batch, which an operator grants. */
export function QueueActions() {
  const { user, queuePosition, verifiedRoles, tagShared, openFlow } = useApp()
  useEffect(() => {
    pingOncePerVisit("campaign_queue_viewed")
  }, [])
  if (!user) return null

  const joinedBadge = (count: number) =>
    count > 0 ? <span className="lcw-row__joined">✓ {count} joined</span> : undefined

  const zkVerified = verifiedRoles.includes("past-zk-user")
  const aztecVerified = verifiedRoles.includes("aztec-sale")

  // Buying the tag is the paid way off the waitlist, so it is quoted at the full schedule: the
  // free tag belongs to the batch route (Granted). "Skip the line" stands in until terms exist.
  const depositSubtext = depositAmountLabel() ?? "Skip the line"

  return (
    <div className="lcw-screen lcw-queue">
      <Backdrop dim />
      <UserHeader user={user} />
      <main className="lcw-queue__content">
        <div className="lcw-queue__position">
          <p className="lcw-queue__label">QUEUE POSITION</p>
          {/* Real position only: a placeholder until /api/admission answers, never the mock. */}
          <p className="lcw-queue__number">
            {queuePosition === null ? "…" : `#${queuePosition.toLocaleString("en-US")}`}
          </p>
          {/* "You moved up +X spots today!" is hidden until movement tracking is real. */}
          {/* Fixed until a real wait estimate exists. */}
          <p className="lcw-queue__wait">
            Estimated wait: <b>~1 day</b>
          </p>
        </div>
        <div className="lcw-queue__actions-wrapper">
          <h2 className="lcw-queue__heading">Jump the queue</h2>
          <div className="lcw-queue__actions">
            <ActionRow
              icon={<span className="lcw-row__zk">zk</span>}
              title="Past zk.money user"
              subtext="Queue jump"
              status={
                zkVerified
                  ? { kind: "done", label: "Verified" }
                  : {
                      kind: "cta",
                      label: "Verify",
                      icon: walletIcon,
                      highlight: true,
                      onClick: () => openFlow("verify-zk"),
                    }
              }
            />
            <hr className="lcw-queue__divider" />
            <ActionRow
              icon={<img src={iconRowAztec} width="27" height="27" alt="" />}
              title="Aztec sale participant"
              subtext="Queue jump"
              status={
                aztecVerified
                  ? { kind: "done", label: "Verified" }
                  : {
                      kind: "cta",
                      label: "Verify",
                      icon: walletIcon,
                      onClick: () => openFlow("verify-aztec"),
                    }
              }
            />
            <hr className="lcw-queue__divider" />
            <ActionRow
              icon={<img src={iconRowShare} width="27" height="27" alt="" />}
              title="Share your @tag"
              subtext="Queue jump"
              status={
                // Sign-ups through the share-tag link outrank the share/completed states: once
                // friends joined, the count IS the row's result.
                user.inviteCountShareOnX > 0
                  ? { kind: "done", label: `${user.inviteCountShareOnX} joined` }
                  : tagShared
                  ? { kind: "done", label: "Completed" }
                  : {
                      kind: "cta",
                      label: "Share",
                      icon: <XGlyph size={14} />,
                      onClick: () => openFlow("share-tag"),
                    }
              }
            />
            <hr className="lcw-queue__divider" />
            <ActionRow
              icon={<img src={iconRowInvite} width="27" height="27" alt="" />}
              title="Invite friends"
              subtext="Queue jump"
              extra={joinedBadge(user.inviteCountGeneral)}
              status={{
                kind: "cta",
                label: "Invite",
                icon: shareBoxIcon,
                onClick: () => openFlow("invite"),
              }}
            />
          </div>
          <h2 className="lcw-queue__heading">Come off the waitlist</h2>
          <div className="lcw-queue__actions">
            <ActionRow
              icon={depositIcon}
              title="Buy your tag for instant access"
              subtext={depositSubtext}
              status={{
                kind: "cta",
                label: "Buy",
                icon: walletIcon,
                highlight: true,
                onClick: () => window.open(walletHandoffUrl(user.handle), "_blank", "noopener"),
              }}
            />
          </div>
          <button className="lcw-queue__notify" onClick={() => openFlow("notifications")}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
              <path d="M20 17h2v2H2v-2h2v-7a8 8 0 1 1 16 0v7Zm-2 0v-7a6 6 0 1 0-12 0v7h12Zm-9 4h6v2H9v-2Z" />
            </svg>
            Get notified when you&rsquo;re off the waitlist
          </button>
        </div>
      </main>
    </div>
  )
}
