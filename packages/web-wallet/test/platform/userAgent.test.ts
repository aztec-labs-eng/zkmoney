// @vitest-environment node
/** The page's browser claims: read once a view subscribes, the string's first, then Client Hints'. */
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { CLIENT_HINTS_WAIT_MS, userAgentClaims } from "../../src/platform/userAgent"

const MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
let answer: (values: { platformVersion: string }) => void
const getHighEntropyValues = vi.fn(
  () => new Promise<{ platformVersion: string }>((resolve) => (answer = resolve)),
)

beforeEach(() => {
  vi.useFakeTimers()
  getHighEntropyValues.mockClear()
  vi.stubGlobal("navigator", {
    userAgent: MAC,
    userAgentData: { platform: "macOS", brands: [], getHighEntropyValues },
  })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it("reads nothing until a view subscribes, then reads once for every reader", () => {
  const claims = userAgentClaims()
  expect(claims.get()).toBeUndefined()
  expect(getHighEntropyValues).not.toHaveBeenCalled()
  claims.subscribe(() => {})
  claims.subscribe(() => {})
  expect(getHighEntropyValues).toHaveBeenCalledTimes(1)
})

it("takes the string's claims after the wait, and Client Hints' once they answer late", async () => {
  const claims = userAgentClaims()
  claims.subscribe(() => {})
  await vi.advanceTimersByTimeAsync(CLIENT_HINTS_WAIT_MS)
  const early = claims.get()
  expect(early).toBeDefined()
  answer({ platformVersion: "26.0.0" })
  await vi.advanceTimersByTimeAsync(0)
  expect(claims.get()).not.toEqual(early)
})
