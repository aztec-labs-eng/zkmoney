// @vitest-environment node
import { createPace } from "@obsidion/core/cadence"
import { describe, expect, it, vi } from "vitest"
import type {
  CardholderService,
  CardTransactionDetails,
  CardVaults,
} from "../../src/card/cardholderService"
import { CARD_ACTIVITY_POLL_MS, openCard } from "../../src/card/cardReads"
import { queries } from "../../src/engine/runtime/query"
import { fixed } from "../../src/engine/runtime/service"
import { memoryStore } from "../../src/engine/store/store"
import { fakeClock, flush } from "../engine/taskTable"

const PENDING: CardTransactionDetails = {
  transactionId: "tx",
  state: "pending",
  amount: "-12.50",
  currency: "USD",
  date: "2026-12-01T10:00:00Z",
}

describe("openCard", () => {
  fakeClock()

  it("reads a shown transaction's details again, so a settlement reaches an open view", async () => {
    let details = PENDING
    const unused = () => Promise.reject(new Error("not in this test"))
    const cardholder: CardholderService = {
      isEligible: unused,
      joinWaitlist: unused,
      apply: unused,
      applicationStatus: unused,
      listCards: unused,
      issueCard: unused,
      listTransactions: unused,
      readTransaction: async () => details,
      lock: unused,
      unlock: unused,
      replace: unused,
      vaultGrant: unused,
      registerVault: unused,
    }
    const vaults: CardVaults = { read: unused, setUp: unused, deposit: unused, withdraw: unused }
    const query = queries({
      pace: createPace(),
      visible: memoryStore(true).readonly,
      now: Date.now,
    })
    const card = openCard(query, {
      cardholder: fixed("cardholder", cardholder),
      vaults: fixed("cardVaults", vaults),
      identity: fixed("cardIdentity", { proof: async () => "proof" }),
    })
    const entry = card.transaction("card", "tx")
    const off = entry.subscribe(() => {})
    await flush()
    details = { ...PENDING, state: "settled", settledAt: "2026-12-02T10:00:00Z" }
    await vi.advanceTimersByTimeAsync(CARD_ACTIVITY_POLL_MS)
    const state = entry.get()
    expect(state.status === "ready" && state.value?.state).toBe("settled")
    off()
  })
})
