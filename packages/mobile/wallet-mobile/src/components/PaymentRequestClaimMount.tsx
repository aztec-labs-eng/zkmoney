import { useCallback } from "react"
import { useRouter } from "expo-router"

import { useRequestDeeplink } from "../hooks/useRequestDeeplink"

/**
 * Global mount for inbound payment-request deeplinks. Lives at the root (over
 * every tab) so a `…/request#<fragment>` link surfaces the fulfill flow even
 * from a cold launch over Home.
 *
 * Routes to `/(tabs)/payments?openRequest=<fragment>` — the same param pattern
 * the Add-funds sheet uses for `openPaylink`. `PaymentLandingScreen` decodes the
 * fragment: fixed-amount requests open the RequestPay review sheet, any-amount
 * requests open the amount-entry flow. Renders nothing.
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
