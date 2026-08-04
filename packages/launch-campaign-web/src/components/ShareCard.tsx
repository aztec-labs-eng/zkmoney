import { GradientInitialAvatar } from "@obsidion/web-ds"
import { referralLinkLabel, TAG_SUFFIX } from "../config"
import { fill, SHARE_CARD } from "../copy"

export interface ShareCardProps {
  handle: string
}

/**
 * The card that rides along with the X post, generated from the user's handle. Shown as a
 * preview on the post-verification screen and in the share-tag modal.
 *
 * The frames show a literal "?username" in the caption; a real user gets their own link, so the
 * handle is substituted here.
 */
export function ShareCard({ handle }: ShareCardProps) {
  return (
    <figure className="lc-sharecard">
      <div className="lc-sharecard__art">
        <p className="lc-sharecard__heading">{SHARE_CARD.heading}</p>
        <div className="lc-sharecard__tag">
          <GradientInitialAvatar name={handle} size={26} ringed />
          <span className="lc-sharecard__handle">@{handle}</span>
          <span className="lc-sharecard__domain">{TAG_SUFFIX}</span>
        </div>
        <span className="lc-sharecard__pill">{SHARE_CARD.pill}</span>
      </div>
      <figcaption className="lc-sharecard__caption">
        {fill(SHARE_CARD.caption, { username: handle })}
      </figcaption>
    </figure>
  )
}
