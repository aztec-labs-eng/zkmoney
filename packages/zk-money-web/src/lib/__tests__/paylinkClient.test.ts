import { describe, it, expect, vi, afterEach } from "vitest"
import { fetchConnectBlob } from "../paylinkClient"

const PAYLINK = "https://paylink.dev.zk.money"
const HANDLE = "a1b2c3d4e5f6a7b8a1b2c3d4e5f6a7b8"
const BLOB = "c29tZS1jaXBoZXJ0ZXh0" // any non-empty base64

function mockResponse(status: number, body: unknown) {
  globalThis.fetch = vi.fn(async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  })) as unknown as typeof fetch
}

afterEach(() => vi.restoreAllMocks())

describe("fetchConnectBlob", () => {
  it("returns ok with the ciphertext on 200", async () => {
    mockResponse(200, { success: true, encryptedData: BLOB })
    expect(await fetchConnectBlob({ paylinkUrl: PAYLINK, handle: HANDLE })).toEqual({
      kind: "ok",
      encryptedData: BLOB,
    })
  })

  it("composes the URL from the handle, trims a trailing slash, and never caches", async () => {
    mockResponse(200, { success: true, encryptedData: BLOB })
    await fetchConnectBlob({ paylinkUrl: PAYLINK + "/", handle: HANDLE })
    expect(globalThis.fetch).toHaveBeenCalledWith(`${PAYLINK}/paylink/connect/${HANDLE}`, {
      cache: "no-store",
    })
  })

  it("maps 404 (redeemed or expired) to not_found", async () => {
    mockResponse(404, { error: "Connect not found" })
    expect(await fetchConnectBlob({ paylinkUrl: PAYLINK, handle: HANDLE })).toEqual({
      kind: "not_found",
    })
  })

  it("maps 5xx to error", async () => {
    mockResponse(500, { error: "boom" })
    expect((await fetchConnectBlob({ paylinkUrl: PAYLINK, handle: HANDLE })).kind).toBe("error")
  })

  it("maps a network throw to error", async () => {
    globalThis.fetch = vi.fn(async () => {
      throw new Error("offline")
    }) as unknown as typeof fetch
    expect(await fetchConnectBlob({ paylinkUrl: PAYLINK, handle: HANDLE })).toEqual({
      kind: "error",
      reason: "network",
    })
  })

  it("errors on a 200 with missing or empty encryptedData", async () => {
    mockResponse(200, { success: true })
    expect((await fetchConnectBlob({ paylinkUrl: PAYLINK, handle: HANDLE })).kind).toBe("error")
    mockResponse(200, { success: true, encryptedData: "" })
    expect((await fetchConnectBlob({ paylinkUrl: PAYLINK, handle: HANDLE })).kind).toBe("error")
  })

  it("errors on a non-JSON body", async () => {
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError("Unexpected token")
      },
    })) as unknown as typeof fetch
    expect((await fetchConnectBlob({ paylinkUrl: PAYLINK, handle: HANDLE })).kind).toBe("error")
  })
})
