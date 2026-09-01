import { beforeEach, describe, expect, it, vi } from "vitest"
import type { Hex } from "viem"
import { NameClaimStore, type NameClaimRecord } from "@obsidion/front-core"
import { webStorage } from "../src/platform/storage/WebStorageAdapter"
import { requireNameClaim } from "../src/features/onboarding/nameClaim"

const mocks = vi.hoisted(() => ({ signDomain: vi.fn() }))

vi.mock("../src/features/onboarding/oxideOnboarding", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  accountServiceFor: () => ({ signDomain: mocks.signDomain }),
}))
vi.mock("../src/config/env", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getConfig: () => ({}),
}))

const RECORD = {
  account: "0x00000000000000000000000000000000000000aa",
  tag: "alice",
  nameHash: `0x${"77".repeat(32)}` as Hex,
  l2Address: `0x${"cd".repeat(32)}` as Hex,
}

const KEYS = { secretKey: {} as never }

function cachedClaim(overrides: Partial<NameClaimRecord> = {}): NameClaimRecord {
  return {
    address: RECORD.l2Address,
    handle: "alice",
    nameHash: RECORD.nameHash,
    signature: "0xcafe",
    nonce: "1",
    deadline: String(Math.floor(Date.now() / 1000) + 3600),
    ...overrides,
  }
}

beforeEach(() => {
  localStorage.clear()
  NameClaimStore.resetForTests()
  NameClaimStore.get(webStorage)
  mocks.signDomain.mockReset()
})

describe("requireNameClaim", () => {
  it("returns a live matching cached claim without touching the server", async () => {
    await NameClaimStore.get().put(cachedClaim())
    const claim = await requireNameClaim(RECORD, KEYS)
    expect(claim.signature).toBe("0xcafe")
    expect(mocks.signDomain).not.toHaveBeenCalled()
  })

  it("re-requests on a cache miss and re-caches the replayed claim", async () => {
    mocks.signDomain.mockResolvedValue({
      signature: "0xbeef",
      nonce: "2",
      deadline: String(Math.floor(Date.now() / 1000) + 3600),
      terms: { fee: "5", minDeposit: "10", nonce: "3", deadline: "9", signature: "0xdd" },
    })
    const claim = await requireNameClaim(RECORD, KEYS)
    expect(mocks.signDomain).toHaveBeenCalledWith({
      nameHash: RECORD.nameHash,
      userAddress: RECORD.account,
    })
    expect(claim.signature).toBe("0xbeef")
    expect(claim.terms?.fee).toBe("5")
    expect((await NameClaimStore.get().get(RECORD.l2Address))?.signature).toBe("0xbeef")
  })

  it("re-requests past an expired or mismatched cached claim", async () => {
    mocks.signDomain.mockResolvedValue({ signature: "0xbeef", nonce: "2", deadline: "9999999999" })
    await NameClaimStore.get().put(cachedClaim({ deadline: "1" }))
    expect((await requireNameClaim(RECORD, KEYS)).signature).toBe("0xbeef")
    await NameClaimStore.get().put(cachedClaim({ nameHash: `0x${"88".repeat(32)}` }))
    expect((await requireNameClaim(RECORD, KEYS)).signature).toBe("0xbeef")
  })

  it("surfaces the server's refusal behind a stable message", async () => {
    mocks.signDomain.mockRejectedValue(new Error("a still-live NameClaim binds this device/name"))
    await expect(requireNameClaim(RECORD, KEYS)).rejects.toThrow(
      "Couldn't refresh the reservation for this name: a still-live NameClaim binds this device/name",
    )
  })
})
