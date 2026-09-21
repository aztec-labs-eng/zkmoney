import cardCoins from "../assets/coins-ring.png"
import cardGradient from "../assets/tag-card-gradient.svg"

/**
 * The Figma `Tag Card` component (Tag Reserved hero): the tag pill over the coins illustration
 * rising from the bottom edge.
 */
export function TagCard({
  handle,
  onShare,
  friendsNeeded,
}: {
  handle: string
  /** Opens the invite flow. Omitted where the card is decoration and there is nothing to share. */
  onShare?: () => void
  friendsNeeded?: number
}) {
  return (
    <div className="lcw-tagcard">
      <img className="lcw-tagcard__gradient" src={cardGradient} alt="" />
      <img className="lcw-tagcard__coins" src={cardCoins} alt="" />
      <div className="lcw-tagcard__head">
        <p className="lcw-tagcard__pill">
          <b>@{handle}</b>
          <span>.zk.money</span>
        </p>
        <p className="lcw-tagcard__caption">Is held until you claim it</p>
      </div>
      {/* The card is the thing people want to show off, so it is also where sharing is offered.
          A pointer reveals it; a keyboard reaches it by focus. It is hidden where there is no
          hover to reveal it with — on a phone the Share on Socials row is the route. */}
      {onShare && (
        <button type="button" className="lcw-tagcard__share" onClick={onShare}>
          <span className="lcw-tagcard__share-title">Share your tag</span>
          <span className="lcw-tagcard__share-body">
            {friendsNeeded
              ? `Post it and invite ${friendsNeeded} friends. Once they join, your tag is free.`
              : "Post it and invite friends. Once they join, your tag is free."}
          </span>
          <span className="lcw-tagcard__share-cta">Share</span>
        </button>
      )}
    </div>
  )
}
