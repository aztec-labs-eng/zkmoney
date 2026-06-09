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

describe("PaylinkStorageClient handshake routes", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("uses /paylink/connect for handshake connect upload, fetch, and delete", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith("/paylink/connect/abc123")) {
        return okResponse({ encryptedData: "ciphertext" })
      }
      return okResponse()
    })
    vi.stubGlobal("fetch", fetchMock)

    const client = new PaylinkStorageClient("http://storage.test")

    await client.storeConnect({
      handle: "abc123",
      encryptedData: "ciphertext",
      commitment: "00".repeat(32),
    })
    await expect(client.fetchConnect("abc123")).resolves.toBe("ciphertext")
    await client.deleteConnect("abc123", "11".repeat(16))

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "http://storage.test/paylink/connect",
      expect.objectContaining({ method: "POST" }),
    )
    expect(fetchMock).toHaveBeenNthCalledWith(2, "http://storage.test/paylink/connect/abc123")
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      "http://storage.test/paylink/connect/abc123",
      expect.objectContaining({ method: "DELETE" }),
    )
  })
})
