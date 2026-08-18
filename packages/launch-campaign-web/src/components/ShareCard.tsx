import { useEffect, useReducer, useState } from "react"
import cardBg from "../assets/card-bg.png"
import coinLeft from "../assets/card-coin-left.png"
import coinRight from "../assets/card-coin-right.png"
import { referralLink, type WaitlistUser } from "../mocks"
import { Spinner } from "./Modal"

/** OG card URLs that finished loading once (so the bytes are browser-cached): remounts, like
 * reopening the share modal, show the card immediately instead of flashing the placeholder. */
const loadedOgUrls = new Set<string>()

/**
 * Preview of the X share card ("I joined zk.money"), used on the Verified screen and inside the
 * Share-your-tag modal, framed like the card X itself would render. The user's real generated
 * card (xAI edit of the OG template, what link previews actually display) is the only design
 * shown while it can still arrive: a spinner frame covers both the URL fetch and the image
 * download, so nothing else flashes before the personalised card. The Figma-export mock canvas
 * with the live tag chip is the terminal fallback, shown only once no generated card is coming
 * (generation gave up, the image failed to load, front-end-only dev). `link` is the invite
 * link's display form.
 */
export function ShareCard({
  user,
  link,
  ogImageUrl,
  ogImagePending = false,
  onCardSettled,
}: {
  user: WaitlistUser
  link?: string
  ogImageUrl?: string | null
  /** True while the generated card may still arrive; keeps the spinner up instead of the canvas. */
  ogImagePending?: boolean
  /** Fired once the card area reached its final visual: the OG image finished loading, or the
   * canvas fallback is what's showing. Never fired while a spinner is up. */
  onCardSettled?: () => void
}) {
  const [, bump] = useReducer((n: number) => n + 1, 0)
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  const showOg = !!ogImageUrl && failedUrl !== ogImageUrl
  const ogLoaded = !!ogImageUrl && loadedOgUrls.has(ogImageUrl)

  const settled = ogLoaded || (!showOg && !ogImagePending)
  useEffect(() => {
    if (settled) onCardSettled?.()
  }, [settled, onCardSettled])

  return (
    <div className="lcw-sharecard">
      {showOg ? (
        <div className="lcw-sharecard__frame">
          {!ogLoaded && <Spinner size={28} />}
          <img
            className={"lcw-sharecard__og" + (ogLoaded ? "" : " lcw-sharecard__og--loading")}
            src={ogImageUrl}
            alt="I joined zk.money"
            onLoad={() => {
              loadedOgUrls.add(ogImageUrl)
              bump()
            }}
            onError={() => setFailedUrl(ogImageUrl)}
          />
        </div>
      ) : ogImagePending ? (
        <div className="lcw-sharecard__frame">
          <Spinner size={28} />
        </div>
      ) : (
        <div className="lcw-sharecard__canvas">
          <img className="lcw-sharecard__bg" src={cardBg} alt="I joined zk.money" />
          <img className="lcw-sharecard__coin lcw-sharecard__coin--left" src={coinLeft} alt="" />
          <img className="lcw-sharecard__coin lcw-sharecard__coin--right" src={coinRight} alt="" />
          <div className="lcw-sharecard__chip">
            <img className="lcw-sharecard__avatar" src={user.avatarUrl} alt="" />
            <p className="lcw-sharecard__handle">@{user.handle}</p>
            <p className="lcw-sharecard__domain">.zk.money</p>
          </div>
        </div>
      )}
      <p className="lcw-sharecard__from">From {link ?? referralLink(user)}</p>
    </div>
  )
}
