// @vitest-environment node
import {
  SavingsFeeError,
  type SavingsMoveRecord,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import type { FundingAmount, SpendShape } from "@obsidion/sdk"
import { describe, expect, it, vi } from "vitest"

vi.mock("../../../src/features/withdraw/useWithdrawals", () => ({ useWithdrawals: () => ({}) }))
vi.mock("../../../src/features/migration/oldVersionBalance", () => ({
  useOldVersionHoldings: () => ({}),
}))
vi.mock("../../../src/features/migration/upgradeLock", () => ({
  useUpgradeLock: () => ({ state: "pending" }),
}))
vi.mock("../../../src/features/identity/walletIdentity", () => ({ loadWalletIdentity: () => null }))
vi.mock("../../../src/features/onboarding/registrationResume", () => ({ unlockedSessionKeys: () => {} }))
vi.mock("../../../src/features/token/oxideToken", () => ({ currentTxAmountCap: () => {} }))
vi.mock("../../../src/config/classArtifacts", () => ({ getWebOxideToken: () => {} }))
vi.mock("../../../src/config/oxideTuple", () => ({}))
vi.mock("../../../src/config/env", () => ({ getConfig: () => ({}) }))
vi.mock("../../../src/features/savings/savingsGateway", () => ({ getSavingsTuple: () => {} }))
vi.mock("../../../src/features/savings/savingsMoveStore", () => ({ getSavingsMoveStore: () => {} }))

const { chainFacts, savingsMoving, savingsWorthMoving, withdrawalInFlight } = await import(
  "../../../src/features/backupPasskey/backupPasskeyFacts"
)

const DAI = 10n ** 18n
const funding = (amount: bigint): FundingAmount =>
  ({ amount, credited: amount / 2n, breakdown: {} } as FundingAmount)
const shape = (notes: bigint[], depositTotal = 0n): SpendShape => ({
  notes,
  depositTotal,
  balance: notes.reduce((a, b) => a + b, 0n) + depositTotal,
})

describe("chainFacts", () => {
  it("names a route that is not live, with nothing to fund", () => {
    const facts = chainFacts({ funding: undefined, shape: shape([3n * DAI]), cap: 5n * DAI })
    expect(facts).toMatchObject({ routeLive: false, fundingAmount: 0n, chunk: { kind: "fits" } })
  })

  it("has no plan over a cap of nothing", () => {
    const facts = chainFacts({ funding: funding(DAI), shape: shape([3n * DAI]), cap: 0n })
    expect(facts).toMatchObject({ plan: false, moves: 0 })
  })
})

describe("withdrawalInFlight", () => {
  it("counts a withdrawal in any phase but the settled ones", () => {
    expect(
      withdrawalInFlight([{ phase: "done" }, { phase: "failed" }, { phase: "recovered" }]),
    ).toBe(false)
    expect(withdrawalInFlight([{ phase: "done" }, { phase: "finalizing_l1" }])).toBe(true)
    expect(withdrawalInFlight([])).toBe(false)
  })
})

describe("savingsWorthMoving", () => {
  it("leaves out no shares, and shares a move out would not pay for", async () => {
    const quote = vi.fn()
    expect(await savingsWorthMoving(0n, quote)).toBe(false)
    expect(quote).not.toHaveBeenCalled()
    const short = async () => {
      throw new SavingsFeeError(2n * DAI)
    }
    expect(await savingsWorthMoving(DAI, short)).toBe(false)
  })

  it("counts shares a move out pays for, and passes any other failure on", async () => {
    expect(await savingsWorthMoving(DAI, async () => ({}))).toBe(true)
    const rpc = async () => {
      throw new Error("rpc")
    }
    await expect(savingsWorthMoving(DAI, rpc)).rejects.toThrow("rpc")
  })
})

describe("savingsMoving", () => {
  const move = (over: Partial<SavingsMoveRecord> = {}) =>
    ({
      direction: "in",
      withdrawalLocalId: "w1",
      escrow: "0x01",
      nonce: "0x02",
      recipientCommitment: "0x03",
      amount: "1",
      startTime: 0,
      ...over,
    } as SavingsMoveRecord)

  it("counts a move until its deposit is claimed or its escrow recovered", () => {
    expect(savingsMoving([move()], [])).toBe(true)
    const claimed = { inboxIndex: "1", amount: "1", claimed: true }
    expect(savingsMoving([move({ deposit: claimed })], [])).toBe(false)
    expect(savingsMoving([move({ recovered: { to: "0x04", txHashes: [] } })], [])).toBe(false)
  })

  const burn = (phase: WithdrawalRecord["phase"]) => ({ localId: "w1", phase } as WithdrawalRecord)

  it("leaves out a move whose burn failed, and a retired one", () => {
    expect(savingsMoving([move()], [burn("failed")])).toBe(false)
    expect(savingsMoving([move()], [burn("done")])).toBe(true)
    expect(savingsMoving([move({ retired: true })], [])).toBe(false)
  })

  it("counts a move out like a move in", () => {
    expect(savingsMoving([move({ direction: "out" })], [burn("done")])).toBe(true)
  })
})
