import {
  decodeDoublerInline,
  decodeLinkFragment,
  decodePaylinkInline,
  LinkKind,
} from "@obsidion/sdk"
import { decodeRequestInline } from "@obsidion/front-core/headless"
import { bestEffortSync } from "@obsidion/core/errors"

/**
 * In-app route for pasted link text — a full URL from any host (`…/link#…`, `…/request#…`,
 * `…/p#…`, `…/pay/<tag>#…`) or a bare fragment. Paylinks route to `/link`, payment
 * requests to `/request`; null when the text decodes as neither, so a stray paste never
 * navigates. Client-side routing here is what keeps the PXE warm — pasting into the address bar
 * costs a full reload.
 */
export function pastedLinkRoute(text: string): string | null {
  const t = text.trim()
  const fragment = t.includes("#") ? t.slice(t.indexOf("#") + 1) : t
  if (!fragment) return null
  const short = decodeLinkFragment(fragment)
  if (short) {
    const opensLink = short.kind === LinkKind.Paylink || short.kind === LinkKind.Doubler
    return opensLink ? `/link#${fragment}` : `/request#${fragment}`
  }
  // A paste that is not a paylink or a doubler may be a request.
  const paylink = bestEffortSync(
    "unknown",
    () => {
      decodePaylinkInline(fragment)
      return true
    },
    false,
  )
  const doubler = bestEffortSync(
    "unknown",
    () => {
      decodeDoublerInline(fragment)
      return true
    },
    false,
  )
  if (doubler) return `/link#${fragment}`
  if (paylink) return `/link#${fragment}`
  try {
    decodeRequestInline(fragment)
    return `/request#${fragment}`
  } catch {
    return null
  }
}
