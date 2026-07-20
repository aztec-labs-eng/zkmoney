import { useEffect, useRef } from "react"
import { Linking } from "react-native"
import { canonicalRequestUrl, isPaylinkUrl } from "../utils/paylinkUrl"
import { logger } from "@obsidion/front-core"

/**
 * Listens for inbound payment-**request** deeplinks — both shapes:
 *
 *   • `zkmoney://request/#<fragment>`               (custom scheme)
 *   • `https://paylink.zk.money/request#<fragment>` (universal link)
 *
 * Sibling of `usePaylinkDeeplink` (which handles `/claim`). A recognised request
 * link is normalised to the canonical https form and handed to `onRequest`; a
 * `/claim` link returns `null` from `canonicalRequestUrl` and is left alone (the
 * claim listener owns it). Handles cold-launch initial URL and warm `url` events.
 */
export function useRequestDeeplink(onRequest: (url: string) => void): void {
  const onRequestRef = useRef(onRequest)
  useEffect(() => {
    onRequestRef.current = onRequest
  }, [onRequest])

  useEffect(() => {
    let cancelled = false

    const handle = (url: string | null) => {
      if (!url || cancelled || !isPaylinkUrl(url)) return
      const canonical = canonicalRequestUrl(url)
      if (!canonical) return
      onRequestRef.current(canonical)
    }

    void Linking.getInitialURL()
      .then(handle)
      .catch((err) => logger.warn("[useRequestDeeplink] getInitialURL failed:", err))

    const sub = Linking.addEventListener("url", ({ url }) => handle(url))

    return () => {
      cancelled = true
      sub.remove()
    }
  }, [])
}
