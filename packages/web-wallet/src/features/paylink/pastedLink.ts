import { decodePaylinkInline } from "@obsidion/sdk"

/**
 * In-app route for pasted paylink text — a full URL from any host (`…/claim#…` from mobile,
 * `…/link#…` from web) or a bare fragment. Null when the text does not decode as a paylink,
 * so a stray paste never navigates. Client-side routing here is what keeps the PXE warm and
 * the MSK in memory — pasting into the address bar costs a full reload plus a passkey prompt.
 */
export function pastedLinkRoute(text: string): string | null {
  const t = text.trim()
  const fragment = t.includes("#") ? t.slice(t.indexOf("#") + 1) : t
  if (!fragment) return null
  try {
    decodePaylinkInline(fragment)
  } catch {
    return null
  }
  return `/link#${fragment}`
}
