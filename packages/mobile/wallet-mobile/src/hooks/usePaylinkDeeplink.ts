import { useEffect, useRef } from "react"
import { Linking } from "react-native"
import { canonicalPaylinkUrl, isPaylinkUrl } from "../utils/paylinkUrl"
import { logger } from "@obsidion/front-core"

/**
 * Listens for inbound paylink deeplinks — both shapes:
 *
 *   • `zkmoney://claim/#<payload>`              (custom scheme, testable without a verified AASA)
 *   • `https://paylink.zk.money/claim#<payload>` (universal link)
 *
 * Handles the cold-launch initial URL and warm `url` events. A recognised
 * **claim** link is normalised to the canonical https form and handed to
 * `openClaim`, which surfaces the global claim sheet. A `/request` link is a
 * paylink but not a claim, so `canonicalPaylinkUrl` returns null and it's left
 * alone (request-open routing is deferred; the app just stays on the current
 * screen).
 *
 * Unmatched deeplinks fall through to expo-router (which ignores them — there's
 * no `+not-found` route), so this listener and the router coexist.
 */
export function usePaylinkDeeplink(openClaim: (url: string, counterparty?: string) => void): void {
  // Keep the latest `openClaim` without re-subscribing the listener.
  const openClaimRef = useRef(openClaim)
  useEffect(() => {
    openClaimRef.current = openClaim
  }, [openClaim])

  useEffect(() => {
    let cancelled = false

    const handle = (url: string | null) => {
      if (!url || cancelled || !isPaylinkUrl(url)) return
      const canonical = canonicalPaylinkUrl(url)
      if (!canonical) return
      openClaimRef.current(canonical)
    }

    // Cold launch: the URL that opened the app.
    void Linking.getInitialURL()
      .then(handle)
      .catch((err) => logger.warn("[usePaylinkDeeplink] getInitialURL failed:", err))

    // Warm: app already running.
    const sub = Linking.addEventListener("url", ({ url }) => handle(url))

    return () => {
      cancelled = true
      sub.remove()
    }
  }, [])
}
