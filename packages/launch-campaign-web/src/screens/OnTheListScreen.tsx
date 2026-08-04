import { PrimaryGradientButton } from "@obsidion/web-ds"
import { Confetti } from "../components/Confetti"
import { ShareCard } from "../components/ShareCard"
import { SiteHeader } from "../components/SiteHeader"
import { paymentTag, referralLink } from "../config"
import { ctaBeforeXLogo, fill, ON_THE_LIST, SHARE_TAG } from "../copy"
import { openCompose, xComposeUrl } from "../lib/share"
import { useQueueStatus } from "../mocks/hooks"

export interface OnTheListScreenProps {
  handle: string
  /** Called for both Share and Skip. Share additionally fires the X compose flow first. */
  onLeave: (via: "share" | "skip") => void
}

/**
 * Screen 2: the one-time post-verification prompt. It is itself the share-tag modal step, so
 * Share hands straight off to Queue Actions rather than showing a success screen.
 */
export function OnTheListScreen({ handle, onLeave }: OnTheListScreenProps) {
  const { position } = useQueueStatus()

  const share = () => {
    // Both happen on click. The site never waits for the post to be confirmed published.
    openCompose(xComposeUrl(SHARE_TAG.postDraft, referralLink(handle)))
    onLeave("share")
  }

  return (
    <>
      <SiteHeader handle={handle} />
      <Confetti />
      <main className="lc-onlist">
        <p className="lc-onlist__position">
          {ON_THE_LIST.positionLabel} #{position.toLocaleString("en-US")}
        </p>
        <h1 className="lc-onlist__headline">{ON_THE_LIST.headline}</h1>
        <p className="lc-onlist__subhead">
          {fill(ON_THE_LIST.subhead, { tag: paymentTag(handle) })}
        </p>

        <ShareCard handle={handle} />

        <p className="lc-onlist__prompt">{ON_THE_LIST.prompt}</p>
        <div className="lc-onlist__cta">
          <PrimaryGradientButton
            title={ctaBeforeXLogo(ON_THE_LIST.cta)}
            trailingIcon="x-logo"
            onClick={share}
          />
        </div>
        <button type="button" className="lc-onlist__skip" onClick={() => onLeave("skip")}>
          {ON_THE_LIST.skip}
        </button>
      </main>
    </>
  )
}
