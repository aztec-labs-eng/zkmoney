import { WalletError } from "@obsidion/core/errors"

/** How far down a chain of causes the page looks for a request that got no answer. */
const DEPTH = 8

/** What fetch rejects with when a request got no response, by engine: WebKit, Chromium, Gecko. */
const NO_RESPONSE = /load failed|failed to fetch|networkerror|network request failed/i

/** One link of a chain: an error that says a request to the network got no answer. */
function silent(e: object): boolean {
  if (e instanceof WalletError) return e.code === "timeout"
  const { name, message, code, status } = e as Record<string, unknown>
  // config-client's profile fetch: the server never answered.
  if (code === "UNREACHABLE") return true
  // An AbortSignal's deadline, and viem's.
  if (name === "TimeoutError") return true
  // viem's transport error: a status means the server answered.
  if (name === "HttpRequestError") return status === undefined
  return e instanceof TypeError && typeof message === "string" && NO_RESPONSE.test(message)
}

/**
 * Whether `e` failed because a request to the network got no answer: the phone is offline, or the
 * network is too slow to answer in time. It follows `cause`, and `data`, where the node's JSON-RPC
 * client keeps the transport's error.
 */
export function unreachable(e: unknown): boolean {
  let at = e
  for (let depth = 0; depth < DEPTH && typeof at === "object" && at !== null; depth++) {
    if (silent(at)) return true
    const { cause, data } = at as { cause?: unknown; data?: unknown }
    at = cause ?? data
  }
  return false
}
