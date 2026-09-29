// @vitest-environment jsdom
import { expect, it, vi } from "vitest"
import { ClaimRateLimitedError, submitClaim } from "../src/eligibility"

it.each([
  [{ "retry-after": "2561" }, 2561],
  [{}, null],
])("submitClaim reads the wait from a 429: %o", async (headers, retryAfterSec) => {
  vi.stubGlobal("fetch", async () => new Response(null, { status: 429, headers }))
  const error = await submitClaim({} as never).catch((err: unknown) => err)
  expect(error).toBeInstanceOf(ClaimRateLimitedError)
  expect((error as ClaimRateLimitedError).retryAfterSec).toBe(retryAfterSec)
  expect((error as Error).message).toBe("claim rejected: 429")
})
