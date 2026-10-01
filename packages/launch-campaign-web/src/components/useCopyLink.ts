import { useEffect, useRef, useState } from "react"
import { OPEN_IN_BROWSER_COPY as COPY } from "@obsidion/passkey-web"

type CopyState = "idle" | "copied" | "failed"

/** A Copy link button's label, its status line, and the copy itself. */
export function useCopyLink(url: string) {
  const [copy, setCopy] = useState<CopyState>("idle")
  const revertTimer = useRef<number>(undefined)
  /** Bumped per copy and on unmount, so only the latest copy on a mounted pane reports. */
  const latestCopy = useRef(0)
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

  return {
    label: copy === "copied" ? COPY.copied : COPY.copyLink,
    status: copy === "copied" ? COPY.copiedStatus : copy === "failed" ? COPY.copyFailed : "",
    copyLink,
  }
}
