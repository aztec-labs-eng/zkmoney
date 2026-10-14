import cardBackground from "../assets/tag-card-bg.webp"

/** The Figma `Tag Card` face: one line saying what the card is proof of, over the tag pill, on
 * the coins background. */
export function TagCardFace({ handle, label }: { handle: string; label: string }) {
  return (
    <>
      <img className="lcw-tagcard__bg" src={cardBackground} alt="" />
      <div className="lcw-tagcard__head">
        <p className="lcw-tagcard__label">{label}</p>
        <p className="lcw-tagcard__pill">
          <b>@{handle}</b>
          <span>.zk.money</span>
        </p>
      </div>
    </>
  )
}

/** The Tag Reserved hero: the reserved tag's card, which is also where sharing is offered. */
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
      <TagCardFace handle={handle} label="I reserved my zk.money tag" />
      {/* The card is the thing people want to show off, so it is also where sharing is offered.
          A pointer reveals it; a keyboard reaches it by focus. It is hidden where there is no
          hover to reveal it with — on a phone the Share on Socials row is the route. */}
      {onShare && (
        <button type="button" className="lcw-tagcard__share" onClick={onShare}>
          <span className="lcw-tagcard__share-title">Share your tag</span>
          <span className="lcw-tagcard__share-body">
            {friendsNeeded
              ? `Post it and invite ${
                  friendsNeeded === 1 ? "a friend" : `${friendsNeeded} friends`
                }. Once they reserve a tag through your link, yours is free.`
              : "Post it and invite friends. Once they reserve a tag through your link, yours is free."}
          </span>
          <span className="lcw-tagcard__share-cta">Share</span>
        </button>
      )}
    </div>
  )
}
