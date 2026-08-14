import { useCallback } from "react"
import { useCopy } from "../../ui/hooks"

/** Web Share with clipboard fallback, shared by the creation result and activity detail. */
export function useRequestLinkSharing(url?: string) {
  const { copied, copy: copyText } = useCopy()

  const copy = useCallback(async () => {
    if (url) await copyText(url)
  }, [copyText, url])

  const share = useCallback(async () => {
    if (!url) return
    if (typeof navigator.share === "function") {
      try {
        await navigator.share({ title: "Payment request", url })
        return
      } catch (cause) {
        if (cause instanceof DOMException && cause.name === "AbortError") return
      }
    }
    await copyText(url)
  }, [copyText, url])

  return { copied, copy, share }
}
