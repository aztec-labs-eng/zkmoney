import { useEffect, useRef, useState } from "react"
import { OPEN_IN_BROWSER_COPY as COPY, currentMenuOnlyHint } from "@obsidion/passkey-web"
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

  const menuOnly = currentMenuOnlyHint()
  return (
    <div className="lcw-escape" data-testid="open-in-browser">
      {menuOnly ? (
        <p className="lcw-escape__hint lcw-escape__hint--lead">{menuOnly}</p>
      ) : (
        <>
          <a className="lcw-btn-gradient lcw-escape__open" href={href}>
            {COPY.open}
          </a>
          <p className="lcw-escape__hint">{COPY.hint}</p>
        </>
      )}
      <p className="lcw-escape__url">{url}</p>
      <GlassPill onClick={() => void copyLink()}>
        {copy === "copied" ? COPY.copied : COPY.copyLink}
      </GlassPill>
      <p className="lcw-escape__status" aria-live="polite">
        {copy === "copied" ? COPY.copiedStatus : copy === "failed" ? COPY.copyFailed : ""}
      </p>
    </div>
  )
}
