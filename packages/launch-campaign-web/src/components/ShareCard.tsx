import cardBg from "../assets/card-bg.png"
import coinLeft from "../assets/card-coin-left.png"
import coinRight from "../assets/card-coin-right.png"
import { referralLink, type WaitlistUser } from "../mocks"

/**
 * Preview of the X share card ("I joined zk.money"), used on the Verified screen and inside the
 * Share-your-tag modal. The gradient backdrop and static card copy are a Figma export; the tag
 * chip is live so the card always shows the user's actual @tag. The real card image is produced
 * server-side (xAI edit of the OG template) and served as the invite link's OG image; `link` is
 * that invite link's display form.
 */
export function ShareCard({ user, link }: { user: WaitlistUser; link?: string }) {
  return (
    <div className="lcw-sharecard">
      <div className="lcw-sharecard__canvas">
        <img className="lcw-sharecard__bg" src={cardBg} alt="I joined zk.money" />
        <img className="lcw-sharecard__coin lcw-sharecard__coin--left" src={coinLeft} alt="" />
        <img className="lcw-sharecard__coin lcw-sharecard__coin--right" src={coinRight} alt="" />
        <div className="lcw-sharecard__chip">
          <img className="lcw-sharecard__avatar" src={user.avatarUrl} alt="" />
          <p className="lcw-sharecard__handle">@{user.handle}</p>
          <p className="lcw-sharecard__domain">.zk.money</p>
        </div>
      </div>
      <p className="lcw-sharecard__from">From {link ?? referralLink(user)}</p>
    </div>
  )
}
