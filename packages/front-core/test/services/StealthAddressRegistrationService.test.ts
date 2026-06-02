/**
 * StealthAddressRegistrationService — gateway POST /register-address HTTP client.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"

import {
  StealthAddressRegistrationService,
  StealthAddressRegistrationError,
  type StealthAddressRegistrationRequest,
} from "../../src/core/services/StealthAddressRegistrationService"

const GATEWAY = "https://gw.example"

function req(
  overrides: Partial<StealthAddressRegistrationRequest> = {},
): StealthAddressRegistrationRequest {
  return {
    tag: "alice",
    addressNonce: 1n,
    depositAddress: `0x${"ab".repeat(20)}`,
    rollupId: "rollup-1",
    timestamp: 1_717_200_000,
    signature: `0x${"cd".repeat(65)}`,
    ...overrides,
  }
}

let fetchMock: ReturnType<typeof vi.fn>

beforeEach(() => {
  fetchMock = vi.fn()
  vi.stubGlobal("fetch", fetchMock)
})
afterEach(() => {
  vi.unstubAllGlobals()
})

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response
}

describe("StealthAddressRegistrationService.register", () => {
  it("POSTs to /register-address and returns the watched status on 2xx", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, { depositAddress: req().depositAddress, status: "pending" }),
    )

    const result = await new StealthAddressRegistrationService(GATEWAY).register(req())
    expect(result).toEqual({ depositAddress: req().depositAddress, status: "pending" })

    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe(`${GATEWAY}/register-address`)
    expect(init.method).toBe("POST")
    const sent = JSON.parse(init.body)
    // addressNonce serialized as a decimal STRING (no JSON precision loss).
    expect(sent.addressNonce).toBe("1")
    expect(sent.timestamp).toBe(1_717_200_000)
    expect(sent.signature).toBe(req().signature)
  })

  it("throws StealthAddressRegistrationError carrying the gateway code on 4xx", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(400, { error: "rollup mismatch", code: "ROLLUP_MISMATCH" }),
    )

    const err = await new StealthAddressRegistrationService(GATEWAY).register(req()).catch((e) => e)
    expect(err).toBeInstanceOf(StealthAddressRegistrationError)
    expect(err.status).toBe(400)
    expect(err.code).toBe("ROLLUP_MISMATCH")
  })

  it("throws when a 2xx response omits depositAddress", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { status: "pending" }))
    await expect(
      new StealthAddressRegistrationService(GATEWAY).register(req()),
    ).rejects.toBeInstanceOf(StealthAddressRegistrationError)
  })

  it("propagates a network failure (retriable)", async () => {
    fetchMock.mockRejectedValue(new Error("network down"))
    await expect(new StealthAddressRegistrationService(GATEWAY).register(req())).rejects.toThrow(
      "network down",
    )
  })
})
