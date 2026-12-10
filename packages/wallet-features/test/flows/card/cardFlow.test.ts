/** The Card screen's flow: one command at a time, a failure that keeps the input, and a replacement. */
import { describe, expect, it, vi } from "vitest"
import { createPace } from "@obsidion/core/cadence"
import { WalletError } from "@obsidion/core/errors"
import {
  fixed,
  memoryStore,
  openCard,
  queries,
  type Card,
  type CardholderService,
  type CardVaults,
  type CardVaultState,
} from "@obsidion/front-core/headless"
import { CARD_FLOW_START, cardFlowTransition, openCardFlow } from "../../../src/flows/card/cardFlow"

const OLD: Card = { cardId: "old", last4: "4821", status: "active", locked: false }
const NEW: Card = { cardId: "new", last4: "9307", status: "active", locked: false }

/** The card services as their ports answer, over a list of cards and the vaults. */
function world(overrides: Partial<CardholderService> = {}) {
  let cards: Card[] = [OLD]
  const vaults = new Map<string, CardVaultState>([
    ["old", { set: true, available: 500n, held: 0n, cardCredit: 0n }],
  ])
  const unused = () => Promise.reject(new Error("not in this test"))
  const cardholder: CardholderService = {
    isEligible: async (country) => country === "MX",
    joinWaitlist: unused,
    apply: unused,
    applicationStatus: async () => "approved",
    listCards: async () => cards,
    issueCard: unused,
    listTransactions: async () => ({ rows: [] }),
    readTransaction: unused,
    lock: unused,
    unlock: unused,
    replace: async (cardId) => {
      cards = [
        ...cards.map((c) => (c.cardId === cardId ? { ...c, status: "cancelled" as const } : c)),
        NEW,
      ]
      return NEW
    },
    registerVault: unused,
    ...overrides,
  }
  const vaultPort: CardVaults = {
    read: async (cardId) => vaults.get(cardId) ?? { set: false },
    setUp: async (cardId) =>
      void vaults.set(cardId, { set: true, available: 0n, held: 0n, cardCredit: 0n }),
    deposit: unused,
    withdraw: async (cardId, amount) => {
      const vault = vaults.get(cardId)
      if (vault?.set) vaults.set(cardId, { ...vault, available: vault.available - amount })
    },
  }
  const query = queries({ pace: createPace(), visible: memoryStore(true).readonly, now: Date.now })
  const card = openCard(query, {
    cardholder: fixed("cardholder", cardholder),
    vaults: fixed("cardVaults", vaultPort),
    identity: fixed("cardIdentity", { proof: async () => "proof" }),
  })
  const flow = openCardFlow({ card })
  const screen = new AbortController()
  flow.start(screen.signal)
  return { card, flow, screen }
}

describe("cardFlowTransition", () => {
  it("runs one command at a time, and takes an answer only for the command out", () => {
    const checking = cardFlowTransition(
      { ...CARD_FLOW_START, country: "MX" },
      { type: "start", task: "check" },
    )
    expect(cardFlowTransition(checking, { type: "start", task: "waitlist" })).toBe(checking)
    expect(cardFlowTransition(checking, { type: "done", task: "lock" })).toBe(checking)
    // The person picked another country while the check ran: its answer is not this country's.
    expect(cardFlowTransition(checking, { type: "checked", country: "US", supported: false })).toBe(
      checking,
    )
  })
})

describe("cardFlowTransition after an application", () => {
  it("marks the application sent, so the form takes no second one", () => {
    const applying = cardFlowTransition(
      { ...CARD_FLOW_START, step: "details" },
      { type: "start", task: "apply" },
    )
    expect(applying.submitted).toBeUndefined()
    const sent = cardFlowTransition(applying, { type: "done", task: "apply" })
    expect(sent).toMatchObject({ busy: undefined, submitted: true })
    // A failed application leaves the form open for another try.
    const failed = cardFlowTransition(applying, {
      type: "failed",
      task: "apply",
      error: new Error("down"),
    })
    expect(failed.submitted).toBeUndefined()
  })
})

describe("openCardFlow", () => {
  it("keeps the country after a failed check, and a second check answers for it", async () => {
    let down = true
    const { flow } = world({
      isEligible: async (country) => {
        if (down) throw new WalletError("card.unreachable")
        return country === "MX"
      },
    })
    flow.pick("MX")
    await flow.check()
    expect(flow.state.get()).toMatchObject({
      country: "MX",
      step: "country",
      failure: { task: "check" },
    })
    down = false
    await flow.check()
    expect(flow.state.get()).toMatchObject({
      step: "result",
      eligibility: { country: "MX", supported: true },
      failure: undefined,
    })
  })

  it("replaces the card, sets up the new vault, then ends once the old funds move", async () => {
    const { flow, card } = world()
    await flow.replace(OLD)
    expect(flow.state.get().replacement).toEqual({ from: OLD, to: NEW, vaultSet: true })
    expect((await card.cards.read()).map((c) => [c.cardId, c.status])).toEqual([
      ["old", "cancelled"],
      ["new", "active"],
    ])
    expect(await card.vault(NEW.cardId).read()).toEqual({
      set: true,
      available: 0n,
      held: 0n,
      cardCredit: 0n,
    })
    await flow.withdraw(OLD.cardId, 500n)
    expect(flow.state.get().replacement).toBeUndefined()
    expect(await card.vault(OLD.cardId).read()).toEqual({
      set: true,
      available: 0n,
      held: 0n,
      cardCredit: 0n,
    })
  })

  it("reports a move as done only when it ran, so a form never closes on a skipped one", async () => {
    let locked!: (card: Card) => void
    const { card, flow } = world({ lock: () => new Promise((resolve) => (locked = resolve)) })
    const locking = flow.setLock(OLD.cardId, true)
    await vi.waitFor(() => expect(locked).toBeTypeOf("function"))
    // The lock is out: the move does not run.
    expect(await flow.withdraw(OLD.cardId, 100n)).toBe(false)
    expect(await card.vault(OLD.cardId).read()).toMatchObject({ available: 500n })
    locked({ ...OLD, locked: true })
    await locking
    expect(await flow.withdraw(OLD.cardId, 100n)).toBe(true)
    expect(await card.vault(OLD.cardId).read()).toMatchObject({ available: 400n })
  })

  it("drops an answer that lands after the screen went", async () => {
    let answer!: (supported: boolean) => void
    const { flow, screen } = world({
      isEligible: () => new Promise((resolve) => (answer = resolve)),
    })
    flow.pick("MX")
    const checking = flow.check()
    await vi.waitFor(() => expect(answer).toBeTypeOf("function"))
    screen.abort()
    answer(true)
    await checking
    expect(flow.state.get()).toMatchObject({ busy: "check", step: "country" })
  })
})
