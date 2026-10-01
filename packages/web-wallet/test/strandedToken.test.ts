/**
 * The Settings recovery's lookup: a registration address is found once the registration seeds its
 * deposit record, and a seeding failure reads as retryable, not as a missing deposit.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { Address } from "viem"
import { SIPADepositStore, type SIPADepositRecord } from "@obsidion/front-core"
import { WebStorageAdapter } from "../src/platform/storage/WebStorageAdapter"

/** One address per test: the store singleton outlives `localStorage.clear()`. */
const sipa = (byte: string) => `0x${byte.repeat(20)}` as Address
const TOKEN = `0x${"22".repeat(20)}` as Address
const CHAIN = 31337

const heal = vi.hoisted(() => ({ healRegistrationDeposits: vi.fn() }))
vi.mock("../src/features/onboarding/registrationDepositSeed", () => heal)
vi.mock("../src/config/env", async (original) => ({
  ...(await original<object>()),
  getConfig: () => ({ l1ChainId: CHAIN }),
}))
vi.mock("../src/config/oxideTuple", async (original) => ({
  ...(await original<object>()),
  l1PublicClient: () => ({
    readContract: async ({ functionName }: { functionName: string }) =>
      ({ balanceOf: 5_000_000n, decimals: 6, symbol: "USDC" }[functionName]),
  }),
}))

const { readStrandedToken } = await import("../src/features/deposit/sipaRecovery")

const seed = (address: Address) =>
  SIPADepositStore.get(new WebStorageAdapter()).upsert(address, { phase: "claimed" }, {
    recipientL2Address: "0xaa",
    messageSecret: "0x1",
    recipientHash: "0x2",
    recoveryAddress: "0x3",
    l1ChainId: CHAIN,
    amount: "0",
    tokenSymbol: "DAI",
    startTime: 0,
    intent: "registration",
  } as Omit<SIPADepositRecord, "sipaAddress" | "phase">)

describe("readStrandedToken", () => {
  beforeEach(() => {
    heal.healRegistrationDeposits.mockReset()
  })

  it("finds a registration address the registration seeds during the lookup", async () => {
    heal.healRegistrationDeposits.mockImplementation(async () => {
      await seed(sipa("11"))
      return 1
    })
    await expect(readStrandedToken(sipa("11"), TOKEN)).resolves.toMatchObject({
      record: { sipaAddress: sipa("11"), intent: "registration" },
      token: { address: TOKEN, symbol: "USDC", decimals: 6 },
      balance: "5",
    })
  })

  it("says a failed seeding is worth retrying, not that the deposit is missing", async () => {
    heal.healRegistrationDeposits.mockRejectedValue(new Error("network down"))
    await expect(readStrandedToken(sipa("33"), TOKEN)).rejects.toThrow(/Check your connection/)
  })

  it("still finds a seeded record when seeding fails", async () => {
    await seed(sipa("44"))
    heal.healRegistrationDeposits.mockRejectedValue(new Error("network down"))
    await expect(readStrandedToken(sipa("44"), TOKEN)).resolves.toMatchObject({ balance: "5" })
  })
})
