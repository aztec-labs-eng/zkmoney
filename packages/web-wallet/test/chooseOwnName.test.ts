import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { PendingRegistrationStore } from "@obsidion/front-core"
import type { Hex } from "viem"
import { seedBootConfig } from "./seedBootConfig"

const h = vi.hoisted(() => ({
  claimTag: vi.fn(async () => ({ kind: "pending" })),
  keys: { secretKey: "sk" },
}))
vi.mock("../src/features/onboarding/oxideOnboarding", () => ({
  claimTag: h.claimTag,
  collectOnboardingKeys: async () => h.keys,
}))

const { chooseOwnName } = await import("../src/features/onboarding/chooseOwnName")
const { loadWalletIdentity, saveWalletIdentity } = await import(
  "../src/features/identity/walletIdentity"
)
const { getPendingStore } = await import("../src/features/onboarding/webRegistration")
const { getConfig } = await import("../src/config/env")

const ACCOUNT = "0x00000000000000000000000000000000000000aa"
const L2_ADDRESS = `0x${"cd".repeat(32)}` as Hex
const account = {} as never
const wallet = {} as never

async function seed(over: { fundedAt?: number } = {}) {
  ;(PendingRegistrationStore as unknown as { instance: unknown }).instance = null
  localStorage.clear()
  await getPendingStore().upsert(
    ACCOUNT,
    {},
    {
      tag: "brave-otter-42",
      nameHash: `0x${"77".repeat(32)}` as Hex,
      l2Address: L2_ADDRESS,
      l1ChainId: 11155111,
      sipaAddress: `0x${"5a".repeat(20)}`,
      depositToken: `0x${"bb".repeat(20)}` as Hex,
      broadcast: true,
      phase: "awaiting_deposit",
      retries: 0,
      startTime: Date.now(),
      ...over,
    },
  )
  await saveWalletIdentity({
    handle: "brave-otter-42",
    address: L2_ADDRESS,
    claimedAt: 1,
    pending: true,
  })
}

describe("chooseOwnName", () => {
  beforeAll(seedBootConfig)
  beforeEach(() => h.claimTag.mockClear())

  it("claims the new name over the unfunded registration at the paid price, and presents it", async () => {
    await seed()
    const replaced = getPendingStore().current()
    await chooseOwnName("river", account, wallet)
    expect(h.claimTag).toHaveBeenCalledWith(
      "river",
      h.keys,
      getConfig(),
      wallet,
      undefined,
      false,
      undefined,
      replaced,
    )
    expect(loadWalletIdentity()).toMatchObject({ handle: "river", pending: true })
  })

  it("asks for the earned schedule when the name is free", async () => {
    await seed()
    const replaced = getPendingStore().current()
    await chooseOwnName("river", account, wallet, true)
    expect(h.claimTag).toHaveBeenCalledWith(
      "river",
      h.keys,
      getConfig(),
      wallet,
      undefined,
      true,
      undefined,
      replaced,
    )
  })

  it("refuses once the first deposit has reached the address", async () => {
    await seed({ fundedAt: Date.now() })
    await expect(chooseOwnName("river", account, wallet)).rejects.toThrow("cannot change")
    expect(h.claimTag).not.toHaveBeenCalled()
    expect(loadWalletIdentity()?.handle).toBe("brave-otter-42")
  })
})
