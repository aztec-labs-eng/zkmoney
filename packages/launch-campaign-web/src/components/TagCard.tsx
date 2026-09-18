import coinLeft from "../assets/card-coin-left.png"
import coinRight from "../assets/card-coin-right.png"

/**
 * The tag card: the reserved tag's pill over a coin cluster on a blue-to-purple gradient. The Tag
 * Reserved hero shows it bare; the Verified page and the invite sheet add the share label and the
 * "Reserve your zk.money tag" chip, where it doubles as the image of the X share card.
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
      <div className="lcw-tagcard__coins" aria-hidden>
        <img className="lcw-tagcard__coin lcw-tagcard__coin--a" src={coinLeft} alt="" />
        <img className="lcw-tagcard__coin lcw-tagcard__coin--b" src={coinRight} alt="" />
        <img className="lcw-tagcard__coin lcw-tagcard__coin--c" src={coinLeft} alt="" />
      </div>
      {chip && <span className="lcw-tagcard__chip">{chip}</span>}
    </div>
  )
}
