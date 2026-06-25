import { useEffect, useRef } from "react"
import { Linking } from "react-native"
import { PaylinkDismissalStore } from "@obsidion/front-core"
import { asyncStorageAdapter } from "@/platform"
import { canonicalPaylinkUrl, isPaylinkUrl, paylinkHashFromUrl } from "../utils/paylinkUrl"

/**
 * Listens for inbound paylink deeplinks — both shapes:
 *
 *   • `zkmoney://claim/<hash>#<key>`        (custom scheme, testable now)
 *   • `https://claim.zk.money/<hash>#<key>` (universal link, needs AASA)
 *
 * Handles the cold-launch initial URL and warm `url` events. A recognised,
 * not-previously-declined link is normalised to the canonical https form and
 * handed to `openClaim`, which surfaces the global Accept/Decline sheet.
 *
 * Unmatched deeplinks fall through to expo-router (which ignores them — there's
 * no `+not-found` route), so this listener and the router coexist.
 */
export function usePaylinkDeeplink(
  openClaim: (url: string, counterparty?: string) => void,
): void {
  // Keep the latest `openClaim` without re-subscribing the listener.
  const openClaimRef = useRef(openClaim)
  useEffect(() => {
    openClaimRef.current = openClaim
  }, [openClaim])

  useEffect(() => {
    let cancelled = false

    const handle = async (url: string | null) => {
      if (!url || cancelled || !isPaylinkUrl(url)) return
      const canonical = canonicalPaylinkUrl(url)
      const hash = paylinkHashFromUrl(url)
      if (!canonical || !hash) return
      try {
        const dismissed = await PaylinkDismissalStore.get(asyncStorageAdapter).has(hash)
        if (dismissed || cancelled) return
      } catch (err) {
        // A dismissal-store read failure shouldn't swallow the link — fall
        // through and present it (better to re-prompt than to drop a claim).
        console.warn("[usePaylinkDeeplink] dismissal check failed:", err)
        if (cancelled) return
      }
      openClaimRef.current(canonical)
    }

    // Cold launch: the URL that opened the app.
    void Linking.getInitialURL()
      .then(handle)
      .catch((err) => console.warn("[usePaylinkDeeplink] getInitialURL failed:", err))

    // Warm: app already running.
    const sub = Linking.addEventListener("url", ({ url }) => void handle(url))

    return () => {
      cancelled = true
      sub.remove()
    }
  }, [])
}
