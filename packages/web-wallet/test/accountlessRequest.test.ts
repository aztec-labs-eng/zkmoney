import { describe, expect, it, vi } from "vitest"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { PublicClient } from "viem"
import type { RegistryTagResolution, RequestInlinePacket } from "@obsidion/front-core"
import { resolveAccountlessRequest } from "../src/features/requests/accountlessRequest"
import {
  buildErc20TransferUri,
  buildErc20TransferUriWithoutAmount,
} from "../src/features/requests/eip681"

const L1_TOKEN = ("0x" + "aa".repeat(20)) as `0x${string}`
const SIPA = ("0x" + "bb".repeat(20)) as `0x${string}`
const REQUESTER_L2 = `0x${"2c".repeat(32)}`
const FEE = 250_000n

vi.mock(import("@obsidion/sdk"), async (importOriginal) => ({
  ...(await importOriginal()),
  readDepositFee: vi.fn(async () => FEE),
  resolveSipaAddress: vi.fn(async () => SIPA),
}))

import { resolveSipaAddress } from "@obsidion/sdk"

function tuple(): OxideEnvTuple {
  return {
    registry: "0x" + "cc".repeat(20),
    ensDomain: "oxidestaging.eth",
    token: L1_TOKEN,
    l2Token: `0x${"1b".repeat(32)}`,
    depositFeeStore: "0x" + "dd".repeat(20),
  } as OxideEnvTuple
}

function packet(overrides: Partial<RequestInlinePacket> = {}): RequestInlinePacket {
  return {
    requestId: `0x${"0a".repeat(32)}`,
    requesterTag: "alice",
    amountAtomic: 1_000_000n,
    networkId: "0xrollup",
    tokenAddress: `0x${"1b".repeat(32)}`,
    tokenDecimals: 6,
    requesterAddress: REQUESTER_L2,
    ...overrides,
  }
}

const resolved: RegistryTagResolution = {
  status: "resolved",
  l2Address: REQUESTER_L2,
  rollupId: "0xrollup",
  sipaStealthPublicKey: { x: 1n, y: 2n },
  xmtpAddress: null,
}

function deps(overrides: Partial<Parameters<typeof resolveAccountlessRequest>[1]> = {}) {
  return {
    tuple: tuple(),
    publicClient: {} as PublicClient,
    resolveRequester: async () => resolved,
    chainId: 11155111,
    ...overrides,
  }
}

describe("resolveAccountlessRequest", () => {
  it("builds a fixed-amount URI carrying amount + fee", async () => {
    const result = await resolveAccountlessRequest(packet(), deps())
    expect(result.sipaAddress).toBe(SIPA)
    expect(result.feeAtomic).toBe(FEE)
    expect(result.grossAtomic).toBe(1_000_000n + FEE)
    expect(result.paymentUri).toBe(
      `ethereum:${L1_TOKEN}@11155111/transfer?address=${SIPA}&uint256=${1_000_000n + FEE}`,
    )
    expect(result.requesterL2Address).toBe(REQUESTER_L2)
    expect(vi.mocked(resolveSipaAddress).mock.lastCall?.[2]).toBe("alice.oxidestaging.eth")
  })

  it("builds an amountless URI for an any-amount link", async () => {
    const result = await resolveAccountlessRequest(packet({ amountAtomic: 0n }), deps())
    expect(result.grossAtomic).toBe(0n)
    expect(result.paymentUri).toBe(`ethereum:${L1_TOKEN}@11155111/transfer?address=${SIPA}`)
  })

  it("throws when the requester is unregistered or the address pin mismatches", async () => {
    await expect(
      resolveAccountlessRequest(
        packet(),
        deps({ resolveRequester: async () => ({ status: "notFound" }) }),
      ),
    ).rejects.toThrow(/no longer registered/)
    await expect(
      resolveAccountlessRequest(packet({ requesterAddress: `0x${"3d".repeat(32)}` }), deps()),
    ).rejects.toThrow(/no longer matches/)
  })

  it("rejects when the SIPA resolve outlives the timeout", async () => {
    vi.mocked(resolveSipaAddress).mockImplementationOnce(
      () => new Promise(() => {}) as Promise<never>,
    )
    await expect(resolveAccountlessRequest(packet(), deps({ timeoutMs: 10 }))).rejects.toThrow(
      /timed out/,
    )
  })
})

describe("eip681", () => {
  it("formats transfer URIs", () => {
    expect(
      buildErc20TransferUri({
        token: L1_TOKEN as never,
        chainId: 1,
        to: SIPA as never,
        rawAmount: 42n,
      }),
    ).toBe(`ethereum:${L1_TOKEN}@1/transfer?address=${SIPA}&uint256=42`)
    expect(
      buildErc20TransferUriWithoutAmount({ token: L1_TOKEN as never, chainId: 1, to: SIPA as never }),
    ).toBe(`ethereum:${L1_TOKEN}@1/transfer?address=${SIPA}`)
  })
})
