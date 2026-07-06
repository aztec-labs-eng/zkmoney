import { useCallback } from "react"
import { useRouter } from "expo-router"

import { useRequestDeeplink } from "../hooks/useRequestDeeplink"

/**
 * Global mount for inbound payment-request deeplinks. Lives at the root (over
 * every tab) so a `…/request#<fragment>` link surfaces the fulfill flow even
 * from a cold launch over Home.
 *
 * The fulfill UI is the existing send flow on `PaymentLandingScreen`, so rather
 * than mount a second payment flow here we route to the Send tab with the
 * request fragment as a param — the same pattern the Add-funds sheet uses for
 * `openPaylink`. `PaymentLandingScreen` decodes it, builds a synthetic contact,
 * and pre-fills the send. Renders nothing.
 */
export function PaymentRequestClaimMount(): null {
  const router = useRouter()

  const openRequest = useCallback(
    (url: string) => {
      // `canonicalRequestUrl` guarantees a `…/request#<fragment>` shape.
      const fragment = url.split("#")[1]
      if (!fragment) return
      router.navigate(`/(tabs)/payments?openRequest=${encodeURIComponent(fragment)}`)
    },
    [router],
  )

  useRequestDeeplink(openRequest)
  return null
}
