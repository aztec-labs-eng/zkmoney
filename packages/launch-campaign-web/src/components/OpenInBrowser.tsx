import { useEffect, useRef, useState } from "react"
import { OPEN_IN_BROWSER_COPY as COPY, currentAppDropsOpenLink } from "@obsidion/passkey-web"
import { carryEscapeParams } from "../lib/browserEscapeUrl"
import { inAppCardShown, inAppCardTapped } from "../lib/inAppPings"
import type { InAppCardWhen } from "../lib/metrics"
import { GlassPill, GradientButton } from "./Chrome"

type CopyState = "idle" | "copied" | "failed"

/**
 * The way out of an app's built-in browser: a link to the phone's browser, and beside it the
 * manual route and a copyable link, shown from the start because the link may do nothing or
 * replace this page with the app's own error. Every in-app card renders this block, so it is
 * where the card is counted: shown once per page load per `when`, and each tap on its controls.
 */
export function OpenInBrowser({
  href,
  url,
  when,
}: {
  href: string
  url: string
  when: InAppCardWhen
}) {
  const [copy, setCopy] = useState<CopyState>("idle")
  const revertTimer = useRef<number>(undefined)
  /** Bumped per copy and on unmount, so only the latest copy on a mounted pane reports. */
  const latestCopy = useRef(0)
  useEffect(() => carryEscapeParams(url), [url])
  useEffect(() => inAppCardShown(when), [when])
  useEffect(
    () => () => {
      latestCopy.current++
      clearTimeout(revertTimer.current)
    },
    [],
  )

  const copyLink = async () => {
    inAppCardTapped(when, "copy_link")
    const mine = ++latestCopy.current
    clearTimeout(revertTimer.current)
    let result: CopyState = "copied"
    try {
      await navigator.clipboard.writeText(url)
    } catch {
      result = "failed"
    }
    if (mine !== latestCopy.current) return
    setCopy(result)
    if (result === "copied") revertTimer.current = window.setTimeout(() => setCopy("idle"), 2000)
  }

  const copyLabel = copy === "copied" ? COPY.copied : COPY.copyLink
  const status = (
    <p className="lcw-escape__status" aria-live="polite">
      {copy === "copied" ? COPY.copiedStatus : copy === "failed" ? COPY.copyFailed : ""}
    </p>
  )
  // Where the app drops the link, Copy link leads and the app's own menu follows.
  if (currentAppDropsOpenLink()) {
    return (
      <div className="lcw-escape" data-testid="open-in-browser">
        <p className="lcw-escape__url">{url}</p>
        <GradientButton className="lcw-escape__primary" onClick={() => void copyLink()}>
          {copyLabel}
        </GradientButton>
        {status}
        <p className="lcw-escape__hint">{COPY.xMenu}</p>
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
        <GlassPill onClick={() => void copyLink()}>{copyLabel}</GlassPill>
      </div>
      {status}
    </div>
  )
}
