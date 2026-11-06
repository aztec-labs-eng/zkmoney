import { memoryStore, type ReadonlyStore } from "@obsidion/front-core"
import {
  currentUserAgentInfo,
  currentUserAgentInfoSync,
  type UserAgentInfo,
} from "@obsidion/passkey-web"

/** How long a reader waits for Client Hints before it takes the user-agent string's claims. */
export const CLIENT_HINTS_WAIT_MS = 1_000

/**
 * This browser's claims, read once a view first subscribes: the user-agent string's after
 * {@link CLIENT_HINTS_WAIT_MS}, then Client Hints' once they answer, however late.
 */
export function userAgentClaims(): ReadonlyStore<UserAgentInfo | undefined> {
  const claims = memoryStore<UserAgentInfo | undefined>(undefined)
  let read = false
  const start = () => {
    read = true
    const fallback = () => claims.update((info) => info ?? currentUserAgentInfoSync())
    const wait = setTimeout(fallback, CLIENT_HINTS_WAIT_MS)
    void currentUserAgentInfo()
      .catch(currentUserAgentInfoSync)
      .then((info) => {
        clearTimeout(wait)
        claims.set(info)
      })
  }
  return {
    get: claims.get,
    subscribe(listener) {
      const off = claims.subscribe(listener)
      if (!read) start()
      return off
    },
  }
}
