import { beforeEach, describe, expect, it, vi } from "vitest"
import { SIPADepositStore, type PendingRegistrationRecord } from "@obsidion/front-core"

const identity = { address: `0x${"cd".repeat(32)}`, handle: "taga", claimedAt: 1 }
vi.mock("../src/features/identity/walletIdentity", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/features/identity/walletIdentity")>()),
  loadWalletIdentity: () => identity,
}))
vi.mock("../src/config/env", () => ({
  getConfig: () => ({ network: "testnet", l1ChainId: 11155111, l1Chain: { name: "Sepolia" } }),
}))

const { getPendingStore } = await import("../src/features/onboarding/webRegistration")
const { registrationForFeed } = await import(
  "../src/features/onboarding/useRegistrationDepositEntry"
)
const { webStorage } = await import("../src/platform/storage/WebStorageAdapter")
const { sweptPhase } = await import("../src/features/onboarding/registrationSweep")

const ACCOUNT = "0x00000000000000000000000000000000000000aa"
const SIPA = "0x00000000000000000000000000000000000000c3"

const record = (over: Partial<PendingRegistrationRecord> = {}): PendingRegistrationRecord =>
  ({
    account: ACCOUNT,
    tag: "taga",
    nameHash: `0x${"77".repeat(32)}`,
    l2Address: identity.address,
    l1ChainId: 11155111,
    sipaAddress: SIPA,
    beneficiaryId: 1,
    depositToken: "0x00000000000000000000000000000000000000d4",
    broadcast: true,
    phase: "funded",
    retries: 0,
    startTime: Date.now(),
    fundedAt: Date.now(),
    ...over,
  } as PendingRegistrationRecord)

const rail = () => SIPADepositStore.get(webStorage)

const seedDeposit = async (phase: string) => {
  await rail().load()
  await rail().upsert(
    SIPA as never,
    { phase } as never,
    {
      amount: String(15n * 10n ** 18n),
      startTime: Date.now(),
    } as never,
  )
}

beforeEach(async () => {
  localStorage.clear()
  ;(SIPADepositStore as unknown as { instance: unknown }).instance = null
  ;(
    (await import("@obsidion/front-core")).PendingRegistrationStore as unknown as {
      instance: unknown
    }
  ).instance = null
  await getPendingStore().load()
  await getPendingStore().upsert(ACCOUNT, {}, record())
})

/**
 * One deposit must produce one row. The registration speaks for it until the rail takes over, and
 * the hand-over is keyed on the rail advancing past `broadcast` — which a manual sweep has to do
 * itself, because the sync loop that would otherwise do it can be behind, or broken.
 */
describe("registration deposit hands over to the rail exactly once", () => {
  it("the registration speaks while the rail is still at broadcast", async () => {
    await seedDeposit("broadcast")
    expect(registrationForFeed()?.tag).toBe("taga")
  })

  it("falls silent once the rail is sweeping, so the feed shows one row", async () => {
    await seedDeposit("sweeping")
    expect(registrationForFeed()).toBeNull()
  })

  it("stays silent through every phase past the sweep", async () => {
    for (const phase of ["pendingClaim", "claimed", "recoverable", "recovered", "failed"]) {
      await seedDeposit(phase)
      expect(registrationForFeed(), `phase ${phase}`).toBeNull()
    }
  })

  it("speaks when the rail has no record of the deposit at all", async () => {
    expect(registrationForFeed()?.tag).toBe("taga")
  })
})

/** The receipt the manual sweep waited for is what moves the rail; nothing else may be waiting. */
describe("a landed manual sweep advances the rail itself", () => {
  it("moves every pre-sweep phase to sweeping", () => {
    for (const phase of ["resolved", "funding", "funded", "broadcast"] as const) {
      expect(sweptPhase(phase), `from ${phase}`).toBe("sweeping")
    }
  })

  it("never walks a further-along or terminal phase backwards", () => {
    for (const phase of [
      "sweeping",
      "pendingClaim",
      "claimed",
      "recoverable",
      "recovered",
      "failed",
    ] as const) {
      expect(sweptPhase(phase), `from ${phase}`).toBe(phase)
    }
  })
})
