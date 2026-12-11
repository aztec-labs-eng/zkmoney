import { createServer, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { CardGatewayClient } from "../../src/card/cardGatewayClient"
import { WalletError } from "../../src/engine/errors"

// A stand-in User Gateway with the routes and the answers of zkmoney-card packages/user-gateway.
let server: Server
let origin = ""
const seen: { method: string; url: string; auth?: string; body: string }[] = []

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    const body = Buffer.concat(chunks).toString()
    seen.push({ method: req.method ?? "", url: req.url ?? "", auth: req.headers.authorization, body })
    const send = (status: number, value: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" })
      res.end(JSON.stringify(value))
    }
    if (req.url === "/card/challenge") return send(200, { challenge: "Y2hhbGxlbmdl" })
    if (req.url === "/card/session") return send(200, { token: "t-1" })
    if (req.url?.startsWith("/card/eligibility")) return send(200, { eligible: req.url.endsWith("GB") })
    if (req.url === "/card" && req.headers.authorization !== "Bearer t-1") return send(401, { error: "no_session" })
    if (req.url === "/card") return send(200, { card: null, delayed: false, keysLoaded: false, owedCents: "0", history: [] })
    if (req.url === "/card/withdrawals") return send(200, { ok: false, maxCents: "499" })
    if (req.url === "/card/garbled") return void res.end("not json")
    return send(409, { error: "vault_fixed" })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())))

describe("CardGatewayClient", () => {
  it("opens a session and sends its token on each later call", async () => {
    const client = new CardGatewayClient(`${origin}/`)
    expect(client.hasSession).toBe(false)
    await client.openSession("0xab", await client.challenge(), "sig")
    expect(client.hasSession).toBe(true)
    expect(await client.summary()).toMatchObject({ card: null, keysLoaded: false })
    expect(seen.at(-1)).toMatchObject({ url: "/card", auth: "Bearer t-1" })
  })

  it("throws card.refused with the status and the gateway's code, and drops a refused session", async () => {
    const client = new CardGatewayClient(origin)
    const error = await client.registerVault("0x1", { kmsKeyId: "k", wrappedKey: "", nonce: "", ciphertext: "" }, true).catch((e) => e)
    expect(error).toBeInstanceOf(WalletError)
    expect(error).toMatchObject({ code: "card.refused", data: { status: "409", error: "vault_fixed" } })
    const unsigned = await client.summary().catch((e) => e)
    expect(unsigned).toMatchObject({ code: "card.refused", data: { status: "401" } })
  })

  it("sends a withdrawal amount as a decimal string, and reads eligibility", async () => {
    const client = new CardGatewayClient(origin)
    expect(await client.withdraw(500n)).toEqual({ ok: false, maxCents: "499" })
    expect(JSON.parse(seen.at(-1)?.body ?? "{}")).toEqual({ amountCents: "500" })
    expect(await client.eligible("GB")).toBe(true)
    expect(await client.eligible("BR")).toBe(false)
  })
})
