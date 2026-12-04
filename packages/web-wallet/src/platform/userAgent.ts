import { bestEffort } from "@obsidion/core/errors"
import { derived, within, type QueryFactory, type ReadonlyStore } from "@obsidion/front-core"
import {
  currentUserAgentInfo,
  currentUserAgentInfoSync,
  type PhoneReach,
  type UserAgentInfo,
} from "@obsidion/passkey-web"
import type { WebAlphaAuthService } from "./auth/WebAlphaAuthService"

const HINTS_WAIT_MS = 1000

/**
 * The live browser's claims for a request that must go out soon: Client Hints get a bounded wait,
 * and a read that stalls or fails leaves the user-agent string's claims standing alone. A prompt
 * has to open on the tap that asked for it.
 */
export async function userAgentInfoSoon(): Promise<UserAgentInfo> {
  const hinted = await bestEffort(
    "timeout",
    within(currentUserAgentInfo(), "client hints", { ms: HINTS_WAIT_MS }),
  )
  return hinted ?? currentUserAgentInfoSync()
}

/**
 * This browser's claims, probed once a view first subscribes: Client Hints' once they answer,
 * however late, and until then those of a read whose wait for them is bounded.
 */
export function userAgentClaims(query: QueryFactory): ReadonlyStore<UserAgentInfo | undefined> {
  const soon = query<[], UserAgentInfo>("userAgentSoon", { load: userAgentInfoSoon })()
  const hinted = query<[], UserAgentInfo>("userAgent", { load: currentUserAgentInfo })()
  return derived([hinted, soon], (late, early) =>
    late.status === "ready" ? late.value : early.status === "ready" ? early.value : undefined,
  )
}

/** Whether this laptop can reach a phone for a passkey, probed once per page; a failed probe is unknown. */
export const phoneReach = (
  query: QueryFactory,
  auth: Pick<WebAlphaAuthService, "probePhoneReach">,
) =>
  query<[], PhoneReach>("phoneReach", {
    load: async () => (await bestEffort("unknown", auth.probePhoneReach())) ?? "unknown",
  })()
