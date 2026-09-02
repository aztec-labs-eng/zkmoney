import badgeSuccess from "../assets/badge-success.png"
import iconRowInvite from "../assets/icon-row-invite.svg"
import { FRIENDS_FOR_FREE_TAG } from "../../lib/rewards/constants"
import { ActionRow, shareBoxIcon, walletIcon } from "../components/ActionRow"
import { Backdrop, GradientButton, UserHeader } from "../components/Chrome"
import { ConfettiBurst } from "../components/ConfettiBurst"
import { freeTagWindowEndsAt, walletHandoffUrl } from "../registration/handoff"
import { depositAmountOnly } from "../registration/registrationFee"
import { useApp } from "../state/app"

const dayMonth = new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric" })

/** Coarse countdown to the reservation deadline, e.g. "7D 23H". */
function remainingLabel(endsAt: number, now = Date.now()): string {
  const hours = Math.max(0, Math.floor((endsAt - now) / 3_600_000))
  return `${Math.floor(hours / 24)}D ${hours % 24}H`
}

function TagExpiryBadge({ endsAt }: { endsAt: number }) {
  return (
    <div className="lcw-status">
      <span className="lcw-status__dot" />
      <span className="lcw-status__label">TAG EXPIRES</span>
      <span className="lcw-status__value">{remainingLabel(endsAt)}</span>
    </div>
  )
}

/**
 * Screen 2: the one-time landing after joining. The tag is reserved, not owned — this screen is
 * where that is said, and where the two ways to keep it sit side by side: earn it with the
 * actions, or pay the deposit now and skip the queue entirely.
 */
export function Verified() {
  const { user, queuePosition, verifiedRoles, openFlow } = useApp()
  if (!user) return null

  const reservedUntil = freeTagWindowEndsAt(user.handle)
  const price = depositAmountOnly()
  const friends = user.inviteCountGeneral + user.inviteCountShareOnX
  const zkVerified = verifiedRoles.includes("past-zk-user")
  // Either route earns the tag; both still owe the activation deposit, so the CTA stays.
  const tagEarned = zkVerified || friends >= FRIENDS_FOR_FREE_TAG
  const dueNow = depositAmountOnly(tagEarned)

  return (
    <div className="lcw-screen lcw-verified">
      <Backdrop dim />
      <ConfettiBurst />
      <UserHeader
        user={user}
        status={reservedUntil ? <TagExpiryBadge endsAt={reservedUntil} /> : undefined}
      />
      <main className="lcw-verified__content">
        {/* Real position only; a non-breaking space holds the line while it loads. */}
        <p className="lcw-verified__position">
          {queuePosition === null
            ? "\u00a0"
            : `WAITLIST POSITION #${queuePosition.toLocaleString("en-US")}`}
        </p>
        <div className="lcw-verified__text">
          <img className="lcw-verified__badge" src={badgeSuccess} alt="" width={141} height={141} />
          <h1 className="lcw-verified__headline">You reserved</h1>
          <p className="lcw-verified__tag">
            <span className="lcw-verified__tag-handle">@{user.handle}</span>
            <span className="lcw-verified__tag-domain">.zk.money</span>
          </p>
          <p className="lcw-verified__subhead">
            {reservedUntil ? `The tag is reserved until ${dayMonth.format(reservedUntil)}. ` : ""}
            {price ? `Earn it free, or get instant access for ${price}.` : "Earn it free."}
          </p>
        </div>
        <div className="lcw-verified__earn">
          <h2 className="lcw-verified__earn-title">Earn it free</h2>
          <div className="lcw-queue__actions lcw-verified__earn-actions">
            <ActionRow
              icon={<span className="lcw-row__zk">zk</span>}
              title="Past zk.money user"
              subtext="Free tag + instant access"
              status={
                zkVerified
                  ? { kind: "done", label: "Verified" }
                  : {
                      kind: "cta",
                      label: "Verify",
                      icon: walletIcon,
                      onClick: () => openFlow("verify-zk"),
                    }
              }
            />
            <hr className="lcw-queue__divider" />
            <ActionRow
              icon={<img src={iconRowInvite} width="27" height="27" alt="" />}
              title="Invite friends"
              subtext={`Free tag \u00b7 ${friends} of ${FRIENDS_FOR_FREE_TAG} friends`}
              status={{
                kind: "cta",
                label: "Invite",
                icon: shareBoxIcon,
                onClick: () => openFlow("invite"),
              }}
            />
          </div>
          <div className="lcw-verified__or">
            <span>or</span>
          </div>
          <GradientButton
            className="lcw-verified__instant"
            onClick={() =>
              window.open(walletHandoffUrl(user.handle, tagEarned), "_blank", "noopener")
            }
          >
            {tagEarned
              ? dueNow
                ? `Claim your free tag for ${dueNow}`
                : "Claim your free tag"
              : dueNow
                ? `Get instant access for ${dueNow}`
                : "Get instant access"}
          </GradientButton>
        </div>
      </main>
    </div>
  )
}
