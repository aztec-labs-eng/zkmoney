/**
 * The wallet half of the sealed hand-off (see `sealed.ts` in `@obsidion/passkey-web`). The fragment
 * comes off the URL before anything else boots, so no router, analytics or error report sees it.
 * The result lands where the bridge frame's write does, so the onboarding take is unchanged.
 */
import {
  HANDOFF_FRAGMENT_PARAM,
  handoffCookie,
  openHandoff,
  readHandoffCookie,
  sharedCookieDomain,
  validateBridgeMessage,
} from "@obsidion/passkey-web"
import { campaignOriginFrom } from "../config/campaignOrigin"
import { writeHandoffMaterial, type HandoffMaterial } from "../platform/storage/handoffMaterial"
import { materialFrom } from "./listener"

export function takeHandoffFragment(
  loc: Location = window.location,
  history: History = window.history,
): string | null {
  const sealed = new URLSearchParams(loc.hash.slice(1)).get(HANDOFF_FRAGMENT_PARAM)
  if (!sealed) return null
  history.replaceState(history.state, "", `${loc.pathname}${loc.search}`)
  return sealed
}

const originOf = (url: string) => {
  try {
    return new URL(url).origin
  } catch {
    return ""
  }
}

export type FragmentEnv = { campaignUrl: string | undefined; rpId: string }

/**
 * Any host on the shared domain can write the cookie, so a tab counts only when the campaign opened
 * it: the referrer stands in for the sender check. The cookie is cleared either way.
 */
export async function receiveHandoffFragment(
  sealed: string,
  env: FragmentEnv,
  doc: Document = document,
  write: (material: HandoffMaterial) => Promise<void> = writeHandoffMaterial,
): Promise<boolean> {
  const campaignOrigin = campaignOriginFrom(env.campaignUrl)
  if (!campaignOrigin) return false
  const secure = doc.location.protocol === "https:"
  const key = readHandoffCookie(doc.cookie, secure)
  const domain = sharedCookieDomain(doc.location.hostname, new URL(campaignOrigin).hostname)
  if (key && domain !== null) doc.cookie = handoffCookie("", domain, secure, 0)
  if (!key || originOf(doc.referrer) !== campaignOrigin) return false
  const verdict = validateBridgeMessage(await openHandoff(key, sealed), { rpId: env.rpId })
  if (!verdict.ok) return false
  await write(materialFrom(verdict.message))
  return true
}
