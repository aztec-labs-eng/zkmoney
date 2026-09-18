import cardCoins from "../assets/tag-card-coins.png"
import cardGradient from "../assets/tag-card-gradient.svg"

/**
 * The Figma `Tag Card` component (Tag Reserved, Invite sheet, Verified, Tag Claimed): the tag pill
 * over the coins illustration rising from the bottom edge. The labelled variant doubles as the
 * visual of the X share card.
 */
export function TagCard({
  handle,
  label,
  chip,
}: {
  handle: string
  label?: string
  chip?: string
}) {
  return (
    <div className="lcw-tagcard">
      <img className="lcw-tagcard__gradient" src={cardGradient} alt="" />
      <img className="lcw-tagcard__coins" src={cardCoins} alt="" />
      {label && <p className="lcw-tagcard__label">{label}</p>}
      <p className="lcw-tagcard__pill">
        <b>@{handle}</b>
        <span>.zk.money</span>
      </p>
      {chip && <span className="lcw-tagcard__chip">{chip}</span>}
    </div>
  )
}
