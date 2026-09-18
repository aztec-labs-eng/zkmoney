import cardCoins from "../assets/card-coins.webp"

/**
 * The tag card: the reserved tag's pill over a coin cluster on a blue-to-purple gradient. The Tag
 * Reserved hero shows it bare; the Verified and Tag Claimed pages and the invite sheet add the
 * share label and the "Reserve your zk.money tag" chip, where it doubles as the X share card.
 */
export function TagCard({
  handle,
  label,
  chip,
  hero = false,
}: {
  handle: string
  label?: string
  chip?: string
  hero?: boolean
}) {
  return (
    <div className={"lcw-tagcard" + (hero ? " lcw-tagcard--hero" : "")}>
      {label && <p className="lcw-tagcard__label">{label}</p>}
      <p className="lcw-tagcard__pill">
        <b>@{handle}</b>
        <span>.zk.money</span>
      </p>
      <img className="lcw-tagcard__coins" src={cardCoins} alt="" />
      {chip && <span className="lcw-tagcard__chip">{chip}</span>}
    </div>
  )
}
