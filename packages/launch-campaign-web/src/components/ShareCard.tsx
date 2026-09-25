import { TagCardFace } from "./TagCard"

/** The tag card at share size (Verified, Tag Claimed, Invite sheet): the visual of the X post.
 * `label` is "I reserved my zk.money tag" until the tag is claimed, "I claimed my zk.money tag" after. */
export function ShareCard({ handle, label }: { handle: string; label: string }) {
  return (
    <div className="lcw-tagcard lcw-tagcard--share">
      <TagCardFace handle={handle} label={label} />
    </div>
  )
}
