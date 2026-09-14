import { beforeEach, describe, expect, it, vi } from "vitest"
import { PendingRegistrationStore } from "@obsidion/front-core"
import { webStorage } from "../src/platform/storage/WebStorageAdapter"
import { saveRegistrationTerms } from "../src/features/onboarding/registrationTerms"

const h = vi.hoisted(() => ({ fundingCut: vi.fn(async () => 1n) }))
vi.mock("@obsidion/sdk", async (original) => ({
  ...(await original<typeof import("@obsidion/sdk")>()),
  readFpcFundingCut: h.fundingCut,
}))
vi.mock("../src/config/env", async (original) => ({
  ...(await original<typeof import("../src/config/env")>()),
  getConfig: () => ({ network: "sandbox" }),
}))
vi.mock("../src/config/oxideTuple", async (original) => ({
  ...(await original<typeof import("../src/config/oxideTuple")>()),
  getOxideTuple: async () => ({ portal: `0x${"11".repeat(20)}` }),
  l1PublicClient: () => ({}),
}))
const { registrationSlice } = await import("../src/features/paylink/sponsoredPaylink")
const account = `0x${"aa".repeat(20)}`
const l2Address = `0x${"bb".repeat(32)}` as const
const sipaAddress = `0x${"cc".repeat(20)}` as const
const deps = { account: { getAddress: () => ({ toString: () => l2Address }) } } as never
const noteAmount = 100n * 10n ** 18n
const store = PendingRegistrationStore.get(webStorage)

beforeEach(async () => {
  localStorage.clear()
  await store.load()
  vi.clearAllMocks()
  await store.upsert(
    account,
    {},
    {
      tag: "alice",
      nameHash: `0x${"dd".repeat(32)}`,
      l2Address,
      l1ChainId: 31337,
      sipaAddress,
      depositToken: `0x${"ee".repeat(20)}`,
      broadcast: true,
      phase: "awaiting_deposit",
      retries: 0,
      startTime: Date.now(),
    },
  )
  saveRegistrationTerms({
    account,
    tag: "alice",
    deadline: 4102444800,
    fee: "500000000000000000",
    minDeposit: "0",
    feeWaived: true,
  })
})

describe("paylink registration funding", () => {
  it("never burns for an ordinary claim, even with an unfunded pending reservation", async () => {
    expect(await registrationSlice(deps, noteAmount, false)).toBeUndefined()
    expect(h.fundingCut).not.toHaveBeenCalled()
    // A second ordinary claim before L1 finalization must also retain its entire note.
    expect(await registrationSlice(deps, noteAmount, false)).toBeUndefined()
  })
  it("funds the reserved SIPA only when explicitly requested", async () => {
    const slice = await registrationSlice(deps, noteAmount, true)
    expect(slice?.l1Recipient.toString().toLowerCase()).toBe(sipaAddress)
    expect(slice?.amount).toBeGreaterThan(500000000000000000n)
    expect(slice?.amount).toBeLessThan(noteAmount)
  })
  it("rejects resumed paid terms even if the cached waiver flag says free", async () => {
    saveRegistrationTerms({
      account,
      tag: "alice",
      deadline: 4102444800,
      fee: "10000000000000000000",
      minDeposit: "5000000000000000000",
      feeWaived: true,
    })
    await expect(registrationSlice(deps, noteAmount, true)).rejects.toThrow(
      "did not waive the tag price",
    )
    expect(h.fundingCut).not.toHaveBeenCalled()
  })
  it("refuses missing terms and notes that cannot cover the slice", async () => {
    await expect(registrationSlice(deps, 1n, true)).rejects.toThrow("cannot cover")
    localStorage.removeItem("webwallet.registration.terms")
    await expect(registrationSlice(deps, noteAmount, true)).rejects.toThrow("did not waive")
  })
})
