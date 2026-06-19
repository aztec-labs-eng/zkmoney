import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { encodeOkResponse } from "@oxide/oxide-lib/codec.js"
import { loadSandboxTeeSigner } from "../../src/services/sandboxTeeSigner.js"

const PUB_X = `0x${"11".repeat(32)}`
const PUB_Y = `0x${"22".repeat(32)}`
const ENCRYPTION_PUB = `0x${"00".repeat(32)}`
const ETH_ADDRESS = `0x${"33".repeat(20)}`

const statusBody = JSON.stringify({
  publicKey: { x: PUB_X, y: PUB_Y },
  ethAddress: ETH_ADDRESS,
  encryptionPublicKey: ENCRYPTION_PUB,
})

function response(body: string, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: vi.fn(async () => body),
  } as unknown as Response
}

describe("SandboxTeeSigner", () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    fetchMock.mockReset()
    vi.stubGlobal("fetch", fetchMock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("loads signer metadata from the relayer and forwards signing calls via oxide RPC envelopes", async () => {
    fetchMock.mockResolvedValueOnce(response(statusBody))

    const signer = await loadSandboxTeeSigner("http://relayer/", {
      headers: { "X-Obsidion-Client": "dev-secret" },
    })

    expect(fetchMock).toHaveBeenCalledWith(
      "http://relayer/tee-signer/status",
      expect.objectContaining({
        method: "GET",
        headers: { "X-Obsidion-Client": "dev-secret" },
      }),
    )
    expect(signer.publicKey.x.toString()).toBe(PUB_X)
    expect(signer.publicKey.y.toString()).toBe(PUB_Y)
    expect(signer.ethAddress.toString().toLowerCase()).toBe(ETH_ADDRESS)
    expect(signer.encryptionPublicKey.toString()).toBe(ENCRYPTION_PUB)

    fetchMock.mockResolvedValueOnce(
      response(
        encodeOkResponse({
          signatures: [],
          exitSignatures: [],
          requiredNullifiers: [],
          teeNotes: [],
          exitMessageHashes: [],
        }),
      ),
    )

    await expect(signer.signTokenOperation({} as any)).resolves.toEqual({
      signatures: [],
      exitSignatures: [],
      requiredNullifiers: [],
      teeNotes: [],
      exitMessageHashes: [],
    })

    expect(fetchMock).toHaveBeenLastCalledWith(
      "http://relayer/tee-signer/rpc",
      expect.objectContaining({
        method: "POST",
        headers: {
          "X-Obsidion-Client": "dev-secret",
          "content-type": "application/json",
        },
      }),
    )
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).method).toBe("signTokenOperation")
  })
})
