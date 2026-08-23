import { afterEach, describe, expect, it, vi } from "vitest"
import { proxyReserveName } from "../src/api/registration"

afterEach(() => vi.unstubAllGlobals())

const VALID = {
  keyId: "0x1111111111111111111111111111111111111111",
  nameHash: `0x${"11".repeat(32)}`,
  userAddress: "0x1111111111111111111111111111111111111111",
  signature: "0xdeadbeef",
}
const DEPS = { accountServiceUrl: "http://localhost:5060" }

describe("proxyReserveName", () => {
  it("rejects a request with no bootstrap signature before ever dialing account-service", async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal("fetch", fetchSpy)
    const result = await proxyReserveName(DEPS, { ...VALID, signature: undefined })
    expect(result.status).toBe(400)
    expect(result.body).toMatchObject({ error: expect.stringContaining("x-obsidion-bootstrap-signature") })
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it("rejects a malformed nameHash / userAddress before dialing account-service", async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal("fetch", fetchSpy)
    expect((await proxyReserveName(DEPS, { ...VALID, nameHash: "0xnothex" })).status).toBe(400)
    expect((await proxyReserveName(DEPS, { ...VALID, userAddress: "0xshort" })).status).toBe(400)
    expect((await proxyReserveName(DEPS, { ...VALID, keyId: "" })).status).toBe(400)
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it("forwards the signed request to /domain/sign and relays a success response verbatim", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        expect(url).toBe("http://localhost:5060/domain/sign")
        expect(init.headers).toMatchObject({ "x-obsidion-bootstrap-signature": VALID.signature })
        expect(JSON.parse(init.body as string)).toEqual({
          keyId: VALID.keyId,
          nameHash: VALID.nameHash,
          userAddress: VALID.userAddress,
        })
        return new Response(JSON.stringify({ signature: "0xclaim", nonce: "1", deadline: "999" }), {
          status: 200,
        })
      }),
    )
    const result = await proxyReserveName(DEPS, VALID)
    expect(result.status).toBe(200)
    expect(result.body).toEqual({ signature: "0xclaim", nonce: "1", deadline: "999" })
  })

  it("relays a refusal's status, body, and Retry-After", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ error: "reserved", details: { reason: "name_reserved" } }), {
            status: 409,
            headers: { "Retry-After": "5" },
          }),
      ),
    )
    const result = await proxyReserveName(DEPS, VALID)
    expect(result.status).toBe(409)
    expect(result.body).toMatchObject({ details: { reason: "name_reserved" } })
    expect(result.retryAfterSec).toBe(5)
  })

  it("answers a clean 503 (not a bare crash) when account-service is unreachable", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("ECONNREFUSED")
      }),
    )
    const result = await proxyReserveName(DEPS, VALID)
    expect(result.status).toBe(503)
    expect(result.retryAfterSec).toBeGreaterThan(0)
  })
})
