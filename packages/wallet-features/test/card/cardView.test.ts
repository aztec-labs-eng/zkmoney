import { describe, expect, it } from "vitest"
import {
  cardFunds,
  independentExitView,
  recoveryProgress,
  type CardVaultSnapshot,
} from "../../src/card/cardView"
const vault: CardVaultSnapshot = {
  id: "vault",
  status: "active",
  observation: {
    state: "current",
    checkpointId: "checkpoint-1",
    revision: "3",
    finality: "finalized",
  },
  available: { purchase: "38260", fast: null },
  admitted_cash: "45000",
  raw_token_cash: "90000",
  holds: "3740",
  unpaid_debits: "1000",
  unpaid_credits: "1200",
  withdrawals: "2000",
  accounting_blocked: false,
  height: "100",
  block_time: "2026-12-18T12:00:00Z",
}
describe("card funds", () => {
  it("uses authoritative capacity and keeps arriving credits out of spendable cash", () => {
    expect(cardFunds(vault, true)).toEqual({
      available: 38260n,
      cash: 45000n,
      pendingCredits: 1200n,
    })
  })
  it.each([
    [{ ...vault, admitted_cash: null }, true],
    [{ ...vault, accounting_blocked: true }, true],
    [{ ...vault, height: null }, true],
    [vault, false],
    [{ ...vault, observation: { ...vault.observation, state: "stale" } }, true],
    [{ ...vault, available: { purchase: null, fast: null } }, true],
  ] as const)("does not guess unavailable capacity", (snapshot, fresh) => {
    expect(cardFunds(snapshot, fresh).available).toBeUndefined()
  })
})
it("uses the exit note maturity, including its request window and partial collection", () => {
  const exit = { state: "included" as const, maturesAt: 3025180n, requested: 500n, collected: 100n }
  expect(independentExitView(exit, 3025179n).state).toBe("waiting")
  expect(independentExitView(exit, 3025180n)).toEqual({
    state: "ready",
    remaining: 400n,
    maturesAt: 3025180n,
  })
  expect(independentExitView({ ...exit, state: "unknown" }, 4025000n).state).toBe("unknown")
})
it("requires the Vault and gateway transitions after an account change", () => {
  expect(recoveryProgress(true, false, true).complete).toBe(false)
  expect(recoveryProgress(true, true, true).complete).toBe(true)
})
