/** The short-link builders' input on this page, which `openPage` builds once and hangs on the page. */
import { decodePaylinkInline, encodeLinkFragment, LinkKind } from "@obsidion/sdk"
import { zkMoneyLinkHostEnabled } from "../config/features"
import { requestLinkOrigin } from "../features/requests/requestLinkCreation"
import type { ShortLinkDeps } from "@obsidion/wallet-features/shortLinks"

/** The SDK's link codec, which Hermes cannot load, and this page's origin and link host. */
export function pageShortLinkDeps(): ShortLinkDeps {
  return {
    origin: location.origin,
    linkHost: zkMoneyLinkHostEnabled,
    requestOrigin: requestLinkOrigin,
    linkFragment: (kind, seed) =>
      encodeLinkFragment(kind === "paylink" ? LinkKind.Paylink : LinkKind.Request, seed),
    decodePaylinkInline,
  }
}
