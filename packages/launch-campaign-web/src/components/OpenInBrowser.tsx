import { useEffect, useRef, useState } from "react"
import { carryEscapeParams } from "../lib/browserEscapeUrl"
import { GlassPill } from "./Chrome"

type CopyState = "idle" | "copied" | "failed"

/**
 * The way out of an app's built-in browser: a link to the phone's browser, and beside it the
 * manual route and a copyable link, shown from the start because the link may do nothing or
 * replace this page with the app's own error.
 */
export function OpenInBrowser({ href, url }: { href: string; url: string }) {
  const [copy, setCopy] = useState<CopyState>("idle")
  const revertTimer = useRef<number>(undefined)
  /** Bumped per copy and on unmount, so only the latest copy on a mounted pane reports. */
  const latestCopy = useRef(0)
  useEffect(() => carryEscapeParams(url), [url])
  useEffect(
    () => () => {
      latestCopy.current++
      clearTimeout(revertTimer.current)
    },
    [],
  )

  const copyLink = async () => {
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

  return (
    <div className="lcw-escape" data-testid="open-in-browser">
      <a className="lcw-btn-gradient lcw-escape__open" href={href}>
        Open in browser
      </a>
      <p className="lcw-escape__hint">Or tap ⋯ in this app and choose Open in browser.</p>
      <p className="lcw-escape__url">{url}</p>
      <GlassPill onClick={() => void copyLink()}>
        {copy === "copied" ? "Copied" : "Copy link"}
      </GlassPill>
      <p className="lcw-escape__status" aria-live="polite">
        {copy === "copied"
          ? "Link copied."
          : copy === "failed"
          ? "Couldn't copy. Press and hold the address above to select and copy it."
          : ""}
      </p>
    </div>
  )
}
