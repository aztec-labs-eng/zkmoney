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

export async function userAgentInfoSoon(): Promise<UserAgentInfo> {
  const hinted = await bestEffort(
    "timeout",
    within(currentUserAgentInfo(), "client hints", { ms: HINTS_WAIT_MS }),
  )
  return hinted ?? currentUserAgentInfoSync()
}

export function userAgentClaims(query: QueryFactory): ReadonlyStore<UserAgentInfo | undefined> {
  const soon = query<[], UserAgentInfo>("userAgentSoon", { load: userAgentInfoSoon })()
  const hinted = query<[], UserAgentInfo>("userAgent", { load: currentUserAgentInfo })()
  return derived([hinted, soon], (late, early) =>
    late.status === "ready" ? late.value : early.status === "ready" ? early.value : undefined,
  )
}

export const phoneReach = (
  query: QueryFactory,
  auth: Pick<WebAlphaAuthService, "probePhoneReach">,
) =>
  query<[], PhoneReach>("phoneReach", {
    load: async () => (await bestEffort("unknown", auth.probePhoneReach())) ?? "unknown",
  })()
