import type { ReactNode } from "react"
import iconAztec from "../assets/icon-aztec.svg"
import { Backdrop, UserHeader, XGlyph } from "../components/Chrome"
import { getReferralStats } from "../mocks"
import { useApp } from "../state/app"
import { useQueueStats } from "../state/useQueueStats"

type RowStatus =
  | { kind: "cta"; label: string; icon: ReactNode; highlight?: boolean; onClick: () => void }
  | { kind: "done"; label: string }

function ActionRow({
  icon,
  title,
  subtext,
  status,
  extra,
}: {
  icon: ReactNode
  title: string
  subtext: string
  status: RowStatus
  extra?: ReactNode
}) {
  return (
    <div className="lcw-row">
      <span className="lcw-row__icon">{icon}</span>
      <span className="lcw-row__info">
        <span className="lcw-row__title">{title}</span>
        <span className="lcw-row__subtext">{subtext}</span>
      </span>
      {extra}
      {status.kind === "cta" ? (
        <button
          className={"lcw-row__cta" + (status.highlight ? " lcw-row__cta--highlight" : "")}
          onClick={status.onClick}
        >
          {status.label}
          {status.icon}
        </button>
      ) : (
        <span className="lcw-row__done">✓ {status.label}</span>
      )}
    </div>
  )
}

const walletIcon = (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
    <path d="M18 7h3a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h15v4ZM4 9v10h16V9H4Zm0-4v2h12V5H4Zm11 8h3v2h-3v-2Z" />
  </svg>
)

const shareBoxIcon = (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
    <path d="M10 3v2H5v14h14v-5h2v6a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h6Zm11 0v8h-2V6.4l-7.8 7.8-1.4-1.4L17.6 5H13V3h8Z" />
  </svg>
)

/** Screen 3: queue position + the four queue-jump action rows. */
export function QueueActions() {
  const { user, verifiedRoles, tagShared, openFlow } = useApp()
  const stats = useQueueStats()
  if (!user) return null
  const referrals = getReferralStats(user)

  const zkVerified = verifiedRoles.includes("past-zk-user")
  const aztecVerified = verifiedRoles.includes("aztec-sale")

  return (
    <div className="lcw-screen lcw-queue">
      <Backdrop dim />
      <UserHeader user={user} />
      <main className="lcw-queue__content">
        <div className="lcw-queue__position">
          <p className="lcw-queue__label">QUEUE POSITION</p>
          <p className="lcw-queue__number">#{stats.position.toLocaleString("en-US")}</p>
          <p className="lcw-queue__delta">▲ You moved up +{stats.deltaToday} spots today!</p>
          <p className="lcw-queue__wait">
            Estimated wait: <b>~{stats.estimatedWaitDays} days</b>
          </p>
        </div>
        <div className="lcw-queue__actions-wrapper">
          <h2 className="lcw-queue__heading">Additional ways to earn early access</h2>
          <div className="lcw-queue__actions">
            <ActionRow
              icon={<span className="lcw-row__zk">zk</span>}
              title="Past zk.money user"
              subtext="Early access"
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
              icon={<img src={iconAztec} width="27" height="27" alt="" />}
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
              icon={<XGlyph size={27} />}
              title="Share your @tag"
              subtext="Queue jump"
              status={
                tagShared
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
              icon={
                <svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
                  <path d="M18.36 15.54a4.5 4.5 0 0 1-6.36 0l-1.06-1.06 1.41-1.42 1.06 1.06a2.5 2.5 0 1 0 3.54-3.53l-1.06-1.06 1.41-1.42 1.06 1.06a4.5 4.5 0 0 1 0 6.37ZM5.64 8.46a4.5 4.5 0 0 1 6.36 0l1.06 1.06-1.41 1.42-1.06-1.06a2.5 2.5 0 1 0-3.54 3.53l1.06 1.06-1.41 1.42-1.06-1.06a4.5 4.5 0 0 1 0-6.37Zm3.53 4.95 4.24-4.24 1.42 1.41-4.25 4.25-1.41-1.42Z" />
                </svg>
              }
              title="Invite friends"
              subtext="Queue jump"
              extra={
                referrals.joinedCount > 0 ? (
                  <span className="lcw-row__joined">✓ {referrals.joinedCount} joined</span>
                ) : undefined
              }
              status={{
                kind: "cta",
                label: "Invite",
                icon: shareBoxIcon,
                onClick: () => openFlow("invite"),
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
