import { describe, expect, it } from "vitest"
import { CardGatewayClient, CardGatewayError } from "../../src/engine/card/cardGateway"

type Call = { url: string; init?: RequestInit }

function fakeFetch(answers: Record<string, { status: number; body: unknown }>) {
  const calls: Call[] = []
  const fetchFn = async (url: string, init?: RequestInit) => {
    calls.push({ url, init })
    const key = `${init?.method ?? "GET"} ${new URL(url).pathname}`
    const answer = answers[key] ?? { status: 404, body: { error: "not found" } }
    return new Response(JSON.stringify(answer.body), { status: answer.status })
  }
  return { calls, fetchFn }
}

describe("CardGatewayClient", () => {
  it("sends the session token on each call after the session opens", async () => {
    const { calls, fetchFn } = fakeFetch({
      "POST /card/session": { status: 200, body: { token: "t1" } },
      "GET /card": { status: 200, body: [{ cardId: "c", status: "active", keysLoaded: true }] },
    })
    const client = new CardGatewayClient("https://gw.example/", fetchFn)
    await client.openSession("0xabc", "ch", "sig")
    const cards = await client.cards()
    expect(cards[0]?.status).toBe("active")
    const headers = calls[1]?.init?.headers as Record<string, string>
    expect(headers.authorization).toBe("Bearer t1")
    expect(calls[1]?.url).toBe("https://gw.example/card")
  })

  it("sends a withdrawal amount as a decimal string", async () => {
    const { calls, fetchFn } = fakeFetch({ "POST /card/withdrawals": { status: 200, body: { ok: false, maxAmount: "5", reason: "x" } } })
    const client = new CardGatewayClient("https://gw.example", fetchFn)
    const r = await client.cosign("0xv", 10n ** 18n)
    expect(r.ok).toBe(false)
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ vault: "0xv", amount: "1000000000000000000" })
  })

  it("raises the gateway's status on a refusal", async () => {
    const { fetchFn } = fakeFetch({ "POST /card/lock": { status: 404, body: { error: "no such card" } } })
    const client = new CardGatewayClient("https://gw.example", fetchFn)
    await expect(client.lock("other")).rejects.toMatchObject({ status: 404 })
    await expect(client.lock("other")).rejects.toBeInstanceOf(CardGatewayError)
  })
})
