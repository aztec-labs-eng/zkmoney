import { useEffect } from "react"
import {
  type InAppUpFront,
  OPEN_IN_BROWSER_COPY as COPY,
  PLAY_STORE_CHROME_URL,
  UPDATE_CHROME_COPY as UPDATE,
  currentAppDropsOpenLink,
} from "@obsidion/passkey-web"
import { carryEscapeParams } from "../lib/browserEscapeUrl"
import { inAppCardShown, inAppCardTapped } from "../lib/inAppPings"
import type { InAppCardWhen } from "../lib/metrics"
import { GlassPill, GradientButton } from "./Chrome"
import { useCopyLink } from "./useCopyLink"

/**
 * The way out of an app's built-in browser: a link to the phone's browser, and beside it the
 * manual route and a copyable link, shown from the start because the link may do nothing or
 * replace this page with the app's own error. `mode` is the up-front card's (`InAppUpFront`).
 * Every in-app card renders this block, so it is where the card is counted: shown once per page
 * load per `when`, and each tap on its controls.
 */
export function OpenInBrowser({
  href,
  url,
  when,
  mode = "leave",
}: {
  href: string
  url: string
  when: InAppCardWhen
  mode?: InAppUpFront
}) {
  const copied = useCopyLink(url)
  useEffect(() => carryEscapeParams(url), [url])
  useEffect(() => inAppCardShown(when), [when])

  const copyLink = () => {
    inAppCardTapped(when, "copy_link")
    void copied.copyLink()
  }
  const updateTapped = () => inAppCardTapped(when, "update_link")

  const copyLabel = copied.label
  const status = (
    <p className="lcw-escape__status" aria-live="polite">
      {copied.status}
    </p>
  )
  const maybeUpdate = mode === "leave-or-update" && (
    <p className="lcw-escape__hint">
      {UPDATE.maybeBefore}
      <a data-testid="update-chrome-maybe" href={PLAY_STORE_CHROME_URL} onClick={updateTapped}>
        {UPDATE.maybeLink}
      </a>
      {UPDATE.maybeAfter}
    </p>
  )
  // A real Chrome: the update leads, and the address stays for after it.
  if (mode === "update") {
    return (
      <div className="lcw-escape" data-testid="open-in-browser">
        <a
          className="lcw-btn-gradient lcw-escape__primary"
          data-testid="update-chrome-link"
          href={PLAY_STORE_CHROME_URL}
          onClick={updateTapped}
        >
          {UPDATE.open}
        </a>
        <p className="lcw-escape__hint">{UPDATE.thenPage}</p>
        <div className="lcw-escape__field">
          <p className="lcw-escape__url">{url}</p>
          <GlassPill onClick={copyLink}>{copyLabel}</GlassPill>
        </div>
        {status}
        <p className="lcw-escape__hint">{UPDATE.noUpdate}</p>
      </div>
    )
  }
  // Where the app drops the link, Copy link leads and the app's own menu follows.
  if (currentAppDropsOpenLink()) {
    return (
      <div className="lcw-escape" data-testid="open-in-browser">
        <p className="lcw-escape__url">{url}</p>
        <GradientButton className="lcw-escape__primary" onClick={copyLink}>
          {copyLabel}
        </GradientButton>
        {status}
        <p className="lcw-escape__hint">{COPY.xMenu}</p>
        {maybeUpdate}
      </div>
    )
  }
  return (
    <div className="lcw-escape" data-testid="open-in-browser">
      <a
        className="lcw-btn-gradient lcw-escape__primary"
        href={href}
        onClick={() => inAppCardTapped(when, "open_link")}
      >
        {COPY.open}
      </a>
      <p className="lcw-escape__hint">{COPY.hint}</p>
      <div className="lcw-escape__field">
        <p className="lcw-escape__url">{url}</p>
        <GlassPill onClick={copyLink}>{copyLabel}</GlassPill>
      </div>
      {status}
      {maybeUpdate}
    </div>
  )
}
