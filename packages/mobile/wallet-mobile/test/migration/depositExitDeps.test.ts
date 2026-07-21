import { afterEach, describe, expect, it, vi } from "vitest"
import type { PublicClient } from "viem"
import type { DepositExitEnumeration, SIPADepositStore } from "@obsidion/front-core"
import {
  makeDepositExitEnumeration,
  memoizeDepositExitEnumeration,
} from "@/migration/depositExitDeps"

vi.mock("@obsidion/front-core", () => ({
  SIPADepositStore: class {},
  createDepositExitL1Reads: vi.fn(() => ({})),
  enumerateDepositExitCandidates: vi.fn(async () => ({ candidates: [], residuals: [] })),
}))
vi.mock("@obsidion/sdk", () => ({
  buildInboxSiblingPathHex: vi.fn(async () => "0x"),
}))

const store = {
  load: async () => {},
  list: () => [{ recipientL2Address: "0x" + "aa".repeat(32) }],
} as unknown as SIPADepositStore

const nodeInfoResponse = {
  ok: true,
  json: async () => ({
    result: { l1ContractAddresses: { inboxAddress: "0x" + "11".repeat(20) } },
  }),
}

afterEach(() => vi.unstubAllGlobals())

describe("makeDepositExitEnumeration — inbox address memo", () => {
  it("re-fetches the inbox address after a failed first call (no poisoned memo)", async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValue(nodeInfoResponse)
    vi.stubGlobal("fetch", fetchMock)

    const enumerate = makeDepositExitEnumeration({
      frozenNodeUrl: "http://frozen-node",
      frozenPortalAddress: "0x" + "22".repeat(20),
      publicClient: {} as PublicClient,
      store,
    })

    await expect(enumerate()).rejects.toThrow("network down")
    await expect(enumerate()).resolves.toEqual({ candidates: [], residuals: [] })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it("a resolved inbox address stays memoized across calls", async () => {
    const fetchMock = vi.fn().mockResolvedValue(nodeInfoResponse)
    vi.stubGlobal("fetch", fetchMock)

    const enumerate = makeDepositExitEnumeration({
      frozenNodeUrl: "http://frozen-node",
      frozenPortalAddress: "0x" + "22".repeat(20),
      publicClient: {} as PublicClient,
      store,
    })

    await enumerate()
    await enumerate()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe("memoizeDepositExitEnumeration", () => {
  const result = (): DepositExitEnumeration =>
    ({ candidates: [], residuals: [] }) as DepositExitEnumeration

  it("two consumers within an attempt share one underlying enumeration", async () => {
    const fn = vi.fn(async () => result())
    const memo = memoizeDepositExitEnumeration(fn)
    const [a, b] = await Promise.all([memo.get(), memo.get()])
    expect(fn).toHaveBeenCalledTimes(1)
    expect(a).toBe(b)
  })

  it("invalidate() starts a fresh attempt — the next get re-enumerates", async () => {
    const fn = vi.fn(async () => result())
    const memo = memoizeDepositExitEnumeration(fn)
    const first = await memo.get()
    memo.invalidate()
    const second = await memo.get()
    expect(fn).toHaveBeenCalledTimes(2)
    expect(second).not.toBe(first)
  })

  it("a rejected read clears itself so a retry re-enumerates", async () => {
    const fn = vi
      .fn<() => Promise<DepositExitEnumeration>>()
      .mockRejectedValueOnce(new Error("rpc down"))
      .mockResolvedValue(result())
    const memo = memoizeDepositExitEnumeration(fn)
    await expect(memo.get()).rejects.toThrow("rpc down")
    await expect(memo.get()).resolves.toEqual({ candidates: [], residuals: [] })
    expect(fn).toHaveBeenCalledTimes(2)
  })
})
