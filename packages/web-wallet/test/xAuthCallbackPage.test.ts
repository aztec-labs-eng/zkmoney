/**
 * The bundle-free callback page the basic-auth gate serves. It is a second implementation of the
 * contract `XCallbackScreen` fulfils, so these run its real inline script against the relay's own
 * readers — a drift in either direction fails here rather than as a five-minute hang in the opener.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  renderXCallbackPage,
  X_CALLBACK_PATH,
  X_RELAY_ALIVE_KEY,
  X_RELAY_BEAT_INTERVAL_MS,
  X_RELAY_RESULT_KEY,
} from "@/features/onboarding/xAuthCallbackPage"
import {
  ALIVE_TIMEOUT_MS,
  msSinceAlive,
  readResult,
  X_RELAY_KEYS,
} from "@/features/onboarding/xAuthRelay"

/** Run the page's inline script as the popup would, with `location.search` set to `query`. */
function runCallbackPage(query: string): () => void {
  const script = renderXCallbackPage().match(/<script>([\s\S]*?)<\/script>/)?.[1]
  if (!script) throw new Error("the rendered page carries no inline script")

  const timers: number[] = []
  const close = vi.fn()
  const status = { textContent: "" }
  new Function(
    "location",
    "localStorage",
    "setInterval",
    "window",
    "document",
    "URLSearchParams",
    script,
  )(
    { search: query },
    localStorage,
    (fn: () => void, ms: number) => timers.push(setInterval(fn, ms) as unknown as number),
    { close },
    { getElementById: () => status },
    URLSearchParams,
  )
  return () => timers.forEach((t) => clearInterval(t))
}

describe("xAuthCallbackPage", () => {
  beforeEach(() => localStorage.clear())
  afterEach(() => vi.useRealTimers())

  it("keeps the single storage contract the relay reads", () => {
    expect(X_RELAY_KEYS.result).toBe(X_RELAY_RESULT_KEY)
    expect(X_RELAY_KEYS.alive).toBe(X_RELAY_ALIVE_KEY)
  })

  it("matches the redirect the account-service is configured with", () => {
    expect(X_CALLBACK_PATH).toBe("/auth/x/callback")
  })

  it("publishes code and state the relay can read back", () => {
    const stop = runCallbackPage("?code=abc&state=xyz")
    expect(readResult()).toEqual({ code: "abc", state: "xyz" })
    stop()
  })

  it("reports X's refusal rather than a missing code", () => {
    const stop = runCallbackPage("?error=access_denied&state=xyz")
    expect(readResult()).toEqual({ state: "xyz", error: "access_denied" })
    stop()
  })

  it("turns a code-less callback into an error the opener can settle on", () => {
    const stop = runCallbackPage("?state=xyz")
    expect(readResult()).toEqual({ state: "xyz", error: "no authorization code" })
    stop()
  })

  it("publishes before it beats, so a visible beacon always has a result behind it", () => {
    const stop = runCallbackPage("?code=abc&state=xyz")
    expect(msSinceAlive()).toBeLessThan(ALIVE_TIMEOUT_MS)
    expect(readResult()).toBeDefined()
    stop()
  })

  it("keeps beating so the opener does not read it as a closed window", () => {
    vi.useFakeTimers()
    const stop = runCallbackPage("?code=abc&state=xyz")
    vi.advanceTimersByTime(X_RELAY_BEAT_INTERVAL_MS * 10)
    expect(msSinceAlive()).toBeLessThan(ALIVE_TIMEOUT_MS)
    stop()
  })

  it("carries no subresource the gate would still be holding back", () => {
    const html = renderXCallbackPage()
    expect(html).not.toMatch(/<script[^>]+src=/i)
    expect(html).not.toMatch(/<link[^>]+href=/i)
  })
})
