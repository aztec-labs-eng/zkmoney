import { describe, it, expect, vi, afterEach } from "vitest"
import { resolveDepositAddress } from "../gatewayClient"

const GATEWAY = "https://ens.dev.zk.money"
const TAG = "alice"
const ADDR = "0x2222222222222222222222222222222222222222"

function mockResponse(status: number, body: unknown) {
  globalThis.fetch = vi.fn(async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  })) as unknown as typeof fetch
}

afterEach(() => vi.restoreAllMocks())

describe("resolveDepositAddress", () => {
  it("returns ok with the checksummed address on 200", async () => {
    mockResponse(200, { depositAddress: ADDR })
    const r = await resolveDepositAddress({ gatewayUrl: GATEWAY, tag: TAG })
    expect(r.kind).toBe("ok")
    if (r.kind === "ok") expect(r.depositAddress.toLowerCase()).toBe(ADDR)
  })

  it("maps 404 to not_found", async () => {
    mockResponse(404, { error: "not registered" })
    expect(await resolveDepositAddress({ gatewayUrl: GATEWAY, tag: TAG })).toEqual({ kind: "not_found" })
  })

  it("maps 5xx to a retriable error (distinct from not_found)", async () => {
    mockResponse(500, { error: "boom" })
    expect((await resolveDepositAddress({ gatewayUrl: GATEWAY, tag: TAG })).kind).toBe("error")
  })

  it("maps a network throw to error", async () => {
    globalThis.fetch = vi.fn(async () => {
      throw new Error("offline")
    }) as unknown as typeof fetch
    expect(await resolveDepositAddress({ gatewayUrl: GATEWAY, tag: TAG })).toEqual({
      kind: "error",
      reason: "network",
    })
  })

  it("errors on a malformed body (missing or non-address depositAddress)", async () => {
    mockResponse(200, { foo: "bar" })
    expect((await resolveDepositAddress({ gatewayUrl: GATEWAY, tag: TAG })).kind).toBe("error")
    mockResponse(200, { depositAddress: "not-an-address" })
    expect((await resolveDepositAddress({ gatewayUrl: GATEWAY, tag: TAG })).kind).toBe("error")
  })
})
