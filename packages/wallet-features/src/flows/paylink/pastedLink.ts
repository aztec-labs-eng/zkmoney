import { decodeLinkFragment, decodePaylinkInline, LinkKind } from "@obsidion/sdk"
import { decodeRequestInline } from "@obsidion/front-core/headless"
import { bestEffortSync } from "@obsidion/core/errors"

export function pastedLinkRoute(text: string): string | null {
  const t = text.trim()
  const fragment = t.includes("#") ? t.slice(t.indexOf("#") + 1) : t
  if (!fragment) return null
  const short = decodeLinkFragment(fragment)
  if (short) return short.kind === LinkKind.Paylink ? `/link#${fragment}` : `/request#${fragment}`
  const paylink = bestEffortSync(
    "unknown",
    () => {
      decodePaylinkInline(fragment)
      return true
    },
    false,
  )
  if (paylink) return `/link#${fragment}`
  try {
    decodeRequestInline(fragment)
    return `/request#${fragment}`
  } catch {
    return null
  }
}
