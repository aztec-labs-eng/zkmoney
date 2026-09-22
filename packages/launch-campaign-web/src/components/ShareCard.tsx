import { CoinRing } from "./CoinRing"
import shareGradient from "../assets/share-card-gradient.svg"

/**
 * The Figma `Reserving Tag Card` component (Verified, Tag Claimed, Invite sheet): the label and tag
 * pill over the coins illustration, doubling as the visual of the X share post.
 */
export function ShareCard({ handle, label, chip }: { handle: string; label: string; chip: string }) {
  return (
    <div className="lcw-sharecard">
      <img className="lcw-sharecard__gradient" src={shareGradient} alt="" />
      <CoinRing className="lcw-sharecard__coins" sizes="477px" />
      <div className="lcw-sharecard__head">
        <p className="lcw-sharecard__label">{label}</p>
        <p className="lcw-sharecard__pill">
          <b>@{handle}</b>
          <span>.zk.money</span>
        </p>
      </div>
      <span className="lcw-sharecard__chip">{chip}</span>
    </div>
  )
}
