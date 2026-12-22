// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest"
import { service } from "@obsidion/front-core"
import { voucherAvailable } from "@obsidion/wallet-features/flows/paylink/sponsoredPaylink"
import { openTestSession } from "../../support/session"
import { closeTestSession } from "../../support/page"

afterEach(() => {
  closeTestSession()
  vi.useRealTimers()
})

it("withholds the gift once the check times out on a session service still building", async () => {
  vi.useFakeTimers()
  const session = openTestSession({
    account: { getAddress: () => ({}) },
    token: service("token", { from: [], retry: "manual" }, () => new Promise<never>(() => {})),
  })
  const answer = voucherAvailable({ session } as never)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(await answer).toBe(false)
})
