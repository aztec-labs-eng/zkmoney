import { afterEach, describe, expect, it, vi } from "vitest"
import { PaylinkStorageClient } from "./PaylinkStorageClient.js"

const okResponse = (body: Record<string, unknown> = {}) =>
  ({
    ok: true,
    status: 200,
    statusText: "OK",
    json: vi.fn(async () => body),
    text: vi.fn(async () => JSON.stringify(body)),
  }) as unknown as Response

describe("PaylinkStorageClient paylink routes", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("stores via POST /paylink/store and fetches via GET /paylink/:hash", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith("/paylink/abc123")) {
        return okResponse({ encryptedData: "ciphertext" })
      }
      return okResponse()
    })
    vi.stubGlobal("fetch", fetchMock)

    const client = new PaylinkStorageClient("http://storage.test")

    await client.storePaylink("abc123", "ciphertext")
    await expect(client.fetchPaylink("abc123")).resolves.toBe("ciphertext")

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "http://storage.test/paylink/store",
      expect.objectContaining({ method: "POST" }),
    )
    expect(fetchMock).toHaveBeenNthCalledWith(2, "http://storage.test/paylink/abc123")
  })

  it("throws on a non-ok store / fetch", async () => {
    const failResponse = {
      ok: false,
      status: 500,
      statusText: "Server Error",
      json: vi.fn(async () => ({})),
      text: vi.fn(async () => ""),
    } as unknown as Response
    vi.stubGlobal("fetch", vi.fn(async () => failResponse))

    const client = new PaylinkStorageClient("http://storage.test")
    await expect(client.storePaylink("h", "c")).rejects.toThrow(/Failed to store paylink/)
    await expect(client.fetchPaylink("h")).rejects.toThrow(/Failed to fetch paylink/)
  })
})
