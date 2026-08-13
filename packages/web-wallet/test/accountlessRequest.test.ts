import { describe, expect, it, vi, beforeEach } from "vitest"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { RegistryTagResolution, RequestInlinePacket } from "@obsidion/front-core"
import type { PublicClient } from "viem"
import { resolveAccountlessRequest } from "../src/features/requests/accountlessRequest"

const SIPA = `0x${"aa".repeat(20)}`
const CCIP_SIPA = `0x${"bb".repeat(20)}`
const L2 = `0x${"cc".repeat(32)}`
const TOKEN = `0x${"22".repeat(20)}`
const FEE = 250_000n

const resolveSipaAddressMock = vi.fn(async () => CCIP_SIPA)
const readDepositFeeMock = vi.fn(async () => FEE)

vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  resolveSipaAddress: (...args: unknown[]) => resolveSipaAddressMock(...args),
  readDepositFee: (...args: unknown[]) => readDepositFeeMock(...args),
}))

const tuple = {
  token: TOKEN,
  l2Token: `0x${"33".repeat(32)}`,
  registry: `0x${"44".repeat(20)}`,
  ensDomain: "sandbox.oxide",
  depositFeeStore: `0x${"55".repeat(20)}`,
} as OxideEnvTuple

const resolved: RegistryTagResolution = {
  status: "resolved",
  l2Address: L2,
  rollupId: "1",
  sipaStealthPublicKey: { x: 1n, y: 2n },
  xmtpAddress: null,
}

function packet(over: Partial<RequestInlinePacket> = {}): RequestInlinePacket {
  return {
    requestId: `0x${"0a".repeat(32)}`,
    requesterTag: "alice",
    requesterAddress: L2,
    amountAtomic: 1_000_000n,
    networkId: "0xrollup",
    tokenAddress: `0x${"1b".repeat(32)}`,
    tokenDecimals: 6,
    tokenSymbol: "BOLD",
    ...over,
  }
}

function deps(resolveRequester: () => Promise<RegistryTagResolution> = async () => resolved) {
  return {
    tuple,
    publicClient: {} as PublicClient,
    resolveRequester,
    chainId: 11155111,
  }
}

describe("resolveAccountlessRequest", () => {
  beforeEach(() => {
    resolveSipaAddressMock.mockClear()
    readDepositFeeMock.mockClear()
  })
  it("uses the embedded SIPA and never CCIP-resolves", async () => {
    const result = await resolveAccountlessRequest(packet({ sipaAddress: SIPA }), deps())
    expect(resolveSipaAddressMock).not.toHaveBeenCalled()
    expect(result.sipaAddress).toBe(SIPA)
    expect(result.grossAtomic).toBe(1_000_000n + FEE)
    expect(result.paymentUri).toContain(SIPA)
    expect(result.paymentUri).toContain(String(1_000_000n + FEE))
    expect(result.tagWarning).toBeUndefined()
  })

  it("keeps the QR when the @tag no longer matches — the SIPA is the payee", async () => {
    const result = await resolveAccountlessRequest(
      packet({ sipaAddress: SIPA }),
      deps(async () => ({ status: "notFound" })),
    )
    expect(result.sipaAddress).toBe(SIPA)
    expect(result.tagWarning).toMatch(/no longer registered/)
  })

  it("CCIP-resolves a legacy packet without a SIPA", async () => {
    const result = await resolveAccountlessRequest(packet(), deps())
    expect(resolveSipaAddressMock).toHaveBeenCalledOnce()
    expect(result.sipaAddress).toBe(CCIP_SIPA)
    expect(result.tagWarning).toBeUndefined()
  })

  it("fails closed on a legacy packet whose @tag is gone", async () => {
    await expect(
      resolveAccountlessRequest(packet(), deps(async () => ({ status: "notFound" }))),
    ).rejects.toThrow(/no longer registered/)
    expect(resolveSipaAddressMock).not.toHaveBeenCalled()
  })
})
