import cardBg from "../assets/card-bg.png"
import coinLeft from "../assets/card-coin-left.png"
import coinRight from "../assets/card-coin-right.png"
import { referralLink, type WaitlistUser } from "../mocks"

/**
 * Preview of the X share card ("I joined zk.money"), used on the Verified screen and inside the
 * Share-your-tag modal, framed like the card X itself would render. `ogImageUrl` shows the user's
 * real generated card (xAI edit of the OG template, what link previews actually display); until
 * that exists the Figma-export mock canvas with the live tag chip stands in. `link` is the invite
 * link's display form.
 */
export function ShareCard({
  user,
  link,
  ogImageUrl,
}: {
  user: WaitlistUser
  link?: string
  ogImageUrl?: string | null
}) {
  return (
    <div className="lcw-sharecard">
      {ogImageUrl ? (
        <img className="lcw-sharecard__og" src={ogImageUrl} alt="I joined zk.money" />
      ) : (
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
      )}
      <p className="lcw-sharecard__from">From {link ?? referralLink(user)}</p>
    </div>
  )
}
