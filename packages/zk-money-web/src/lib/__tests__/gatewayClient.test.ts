import { describe, it, expect, vi, afterEach } from "vitest"
import { privateKeyToAccount } from "viem/accounts"
import { resolveDepositAddress, depositDigest } from "../gatewayClient"

// Hardhat well-known test keys.
const account = privateKeyToAccount(
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
)
const other = privateKeyToAccount(
  "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
)
const SIGNER = account.address

const GATEWAY = "https://ens.dev.zk.money"
const TAG = "alice"
const TOKEN = "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd" as const
const ADDR = "0x2222222222222222222222222222222222222222" as const
const OTHER_ADDR = "0x3333333333333333333333333333333333333333" as const
const CHAIN = 11155111
const NOW = 1_900_000_000

function mockResponse(status: number, body: unknown) {
  globalThis.fetch = vi.fn(async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  })) as unknown as typeof fetch
}

function sign(
  signer: typeof account,
  addr: `0x${string}`,
  expires: number,
  chainId = CHAIN,
  token: `0x${string}` = TOKEN,
) {
  return signer.signMessage({ message: { raw: depositDigest(TAG, addr, token, chainId, expires) } })
}

afterEach(() => vi.restoreAllMocks())

describe("resolveDepositAddress", () => {
  it("returns ok for a correctly signed, unexpired response", async () => {
    const expires = NOW + 600
    const signature = await sign(account, ADDR, expires)
    mockResponse(200, { depositAddress: ADDR, token: TOKEN, chainId: CHAIN, expires, signature })
    const r = await resolveDepositAddress({ gatewayUrl: GATEWAY, tag: TAG, signerAddress: SIGNER, nowSec: NOW })
    expect(r.kind).toBe("ok")
    if (r.kind === "ok") expect(r.data.depositAddress.toLowerCase()).toBe(ADDR)
  })

  it("errors when the signature is from the wrong signer", async () => {
    const expires = NOW + 600
    const signature = await sign(other, ADDR, expires)
    mockResponse(200, { depositAddress: ADDR, token: TOKEN, chainId: CHAIN, expires, signature })
    const r = await resolveDepositAddress({ gatewayUrl: GATEWAY, tag: TAG, signerAddress: SIGNER, nowSec: NOW })
    expect(r.kind).toBe("error")
  })

  it("errors when the address is tampered (sig over a different address)", async () => {
    const expires = NOW + 600
    const signature = await sign(account, ADDR, expires) // signs over ADDR...
    mockResponse(200, { depositAddress: OTHER_ADDR, token: TOKEN, chainId: CHAIN, expires, signature }) // ...but body claims OTHER_ADDR
    const r = await resolveDepositAddress({ gatewayUrl: GATEWAY, tag: TAG, signerAddress: SIGNER, nowSec: NOW })
    expect(r.kind).toBe("error")
  })

  it("errors when expired", async () => {
    const expires = NOW - 1
    const signature = await sign(account, ADDR, expires)
    mockResponse(200, { depositAddress: ADDR, token: TOKEN, chainId: CHAIN, expires, signature })
    const r = await resolveDepositAddress({ gatewayUrl: GATEWAY, tag: TAG, signerAddress: SIGNER, nowSec: NOW })
    expect(r).toEqual({ kind: "error", reason: "expired" })
  })

  it("maps 404 to not_found", async () => {
    mockResponse(404, { error: "not registered" })
    const r = await resolveDepositAddress({ gatewayUrl: GATEWAY, tag: TAG, signerAddress: SIGNER, nowSec: NOW })
    expect(r).toEqual({ kind: "not_found" })
  })

  it("maps 5xx to a (retriable) error, distinct from not_found", async () => {
    mockResponse(500, { error: "boom" })
    const r = await resolveDepositAddress({ gatewayUrl: GATEWAY, tag: TAG, signerAddress: SIGNER, nowSec: NOW })
    expect(r.kind).toBe("error")
  })

  it("maps a network throw to error", async () => {
    globalThis.fetch = vi.fn(async () => {
      throw new Error("offline")
    }) as unknown as typeof fetch
    const r = await resolveDepositAddress({ gatewayUrl: GATEWAY, tag: TAG, signerAddress: SIGNER, nowSec: NOW })
    expect(r).toEqual({ kind: "error", reason: "network" })
  })

  it("errors on a malformed body (missing signature)", async () => {
    mockResponse(200, { depositAddress: ADDR, token: TOKEN, chainId: CHAIN, expires: NOW + 600 })
    const r = await resolveDepositAddress({ gatewayUrl: GATEWAY, tag: TAG, signerAddress: SIGNER, nowSec: NOW })
    expect(r.kind).toBe("error")
  })
})
