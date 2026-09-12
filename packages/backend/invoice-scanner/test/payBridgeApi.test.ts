/**
 * The Bridge HTTP client. What matters here is what the transport can hide: an account list that
 * stops at its first page reads, to everything above it, as an account that does not exist.
 */
import { describe, expect, it } from "vitest"

import { HttpBridgeApi } from "../src/pay/index.js"

const CUSTOMER = "cust_test"

/** Bridge's page size. A full page is the only signal that there is another. */
const PAGE = 100

const fullPage = (prefix: string) =>
  Array.from({ length: PAGE }, (_, i) => ({ id: `${prefix}_${i}` }))

/** A fetch answering the given pages in order, recording every URL it was asked for. */
function paging(pages: { id: string }[][]) {
  const urls: string[] = []
  const fetch = (async (input: RequestInfo | URL) => {
    const url = String(input)
    urls.push(url)
    const after = new URL(url).searchParams.get("starting_after")
    const at = after ? pages.findIndex((p) => p.some((a) => a.id === after)) + 1 : 0
    return new Response(JSON.stringify({ data: pages[at] ?? [] }), { status: 200 })
  }) as typeof globalThis.fetch
  return { api: new HttpBridgeApi({ apiKey: "k", customerId: CUSTOMER, fetch }), urls }
}

describe("listing the accounts Bridge holds", () => {
  it("reads past the first page, so a supplier filed long ago is still found", async () => {
    const first = fullPage("old")
    const { api, urls } = paging([first, [{ id: "ext_acct_held" }]])

    const all = await api.externalAccounts()

    expect(all).toHaveLength(PAGE + 1)
    expect(all.at(-1)!.id).toBe("ext_acct_held")
    expect(urls).toHaveLength(2)
    expect(urls[1]).toContain(`starting_after=${first.at(-1)!.id}`)
  })

  it("asks once when one page holds everything", async () => {
    const { api, urls } = paging([[{ id: "ext_acct_only" }]])
    expect(await api.externalAccounts()).toHaveLength(1)
    expect(urls).toHaveLength(1)
  })

  it("stops rather than paging for ever when every page comes back full", async () => {
    let asked = 0
    const fetch = (async () => {
      asked += 1
      return new Response(JSON.stringify({ data: fullPage(`p${asked}`) }), { status: 200 })
    }) as typeof globalThis.fetch
    await new HttpBridgeApi({ apiKey: "k", customerId: CUSTOMER, fetch }).externalAccounts()
    expect(asked).toBe(20)
  })
})
