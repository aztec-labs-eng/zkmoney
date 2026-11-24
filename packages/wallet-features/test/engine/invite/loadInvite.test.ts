/** The invite read: the code and whether a referral is credited. */
import { afterEach, describe, expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { loadInvite } from "../../../src/engine/invite/loadInvite"
afterEach(() => vi.unstubAllGlobals())

const config = { accountServiceUrl: "https://account.test", accountServiceTestMode: false }

/** An account service answering the invite code and `credited` referrals. */
function service(credited: number) {
  const fetch = vi.fn(async (url: string) => {
    const path = new URL(url).pathname
    const body = path === "/domain/invite" ? { code: "k7q2m9x" } : { pending: 1, credited }
    return new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } })
  })
  vi.stubGlobal("fetch", fetch)
  return fetch
}

/** A session over a page with `config`, whose auth holds `secretKey`. */
const session = (secretKey: Fr | undefined) =>
  ({ page: { config }, auth: { getSecretKey: async () => secretKey } } as never)
const unlocked = () => session(new Fr(123n))
const locked = () => session(undefined)

describe("loadInvite", () => {
  it("reads the code and a referral not yet credited", async () => {
    const fetch = service(0)
    await expect(loadInvite(unlocked())).resolves.toEqual({ code: "k7q2m9x", credited: false })
    const paths = fetch.mock.calls.map(([url]) => url.split("?")[0])
    expect(paths.sort()).toEqual([
      `${config.accountServiceUrl}/domain/invite`,
      `${config.accountServiceUrl}/domain/invite/status`,
    ])
  })

  it("reports a credited referral", async () => {
    service(1)
    await expect(loadInvite(unlocked())).resolves.toEqual({ code: "k7q2m9x", credited: true })
  })

  it("reads nothing while the wallet is locked", async () => {
    const fetch = service(1)
    await expect(loadInvite(locked())).resolves.toEqual({ credited: false })
    expect(fetch).not.toHaveBeenCalled()
  })
})
