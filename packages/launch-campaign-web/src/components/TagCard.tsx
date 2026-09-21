import cardCoins from "../assets/coins-ring.png"
import cardGradient from "../assets/tag-card-gradient.svg"

/**
 * The Figma `Tag Card` component (Tag Reserved hero): the tag pill over the coins illustration
 * rising from the bottom edge.
 */
export function TagCard({ handle }: { handle: string }) {
  return (
    <div className="lcw-tagcard">
      <img className="lcw-tagcard__gradient" src={cardGradient} alt="" />
      <img className="lcw-tagcard__coins" src={cardCoins} alt="" />
      <p className="lcw-tagcard__pill">
        <b>@{handle}</b>
        <span>.zk.money</span>
      </p>
    </div>
  )
}
