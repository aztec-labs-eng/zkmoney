import { useApp } from "../state/AppContext"
import { verified as copy, referralLink } from "../copy"
import bgGlow from "../assets/bg-glow.svg"
import coinLeft from "../assets/zk-coin-left.webp"
import coinRight from "../assets/zk-coin-right.webp"

/**
 * The dynamically generated share card ("I joined zk.money" + the user's @tag), used on Screen 2
 * and in the Share-your-tag modal, with its "From invite.zk.money/?<handle>" caption.
 */
export function ShareCard() {
  const { user } = useApp()
  return (
    <div className="lc-share-card-wrap">
      <div className="lc-share-card">
        <div className="lc-share-card__glow" aria-hidden>
          <img src={bgGlow} alt="" />
        </div>
        <p className="lc-share-card__title">{copy.cardTitle}</p>
        <img className="lc-share-card__coin lc-share-card__coin--left" src={coinLeft} alt="" />
        <img className="lc-share-card__coin lc-share-card__coin--right" src={coinRight} alt="" />
        <div className="lc-share-card__chip">
          <img className="lc-share-card__avatar" src={user.avatarUrl} alt="" />
          <span className="lc-share-card__handle">@{user.handle}</span>
          <span className="lc-share-card__domain">.zk.money</span>
        </div>
        <span className="lc-share-card__pill">{copy.cardPill}</span>
      </div>
      <p className="lc-share-card__caption">{copy.cardCaption(user.handle)}</p>
    </div>
  )
}

export function referralUrl(handle: string): string {
  return `https://${referralLink(handle)}`
}
