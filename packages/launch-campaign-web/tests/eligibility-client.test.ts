// @vitest-environment jsdom
import { expect, it, vi } from "vitest"
import { SignedOutError, submitClaim } from "../src/eligibility"

it.each([
  [401, true],
  [500, false],
])("submitClaim marks a %s as a missing session: %s", async (status, signedOut) => {
  vi.stubGlobal("fetch", async () => new Response(null, { status }))
  const error = await submitClaim({} as never).catch((err: unknown) => err)
  expect(error instanceof SignedOutError).toBe(signedOut)
  expect((error as Error).message).toBe(`claim rejected: ${status}`)
})
