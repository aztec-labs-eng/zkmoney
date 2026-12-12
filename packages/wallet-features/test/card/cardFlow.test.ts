import { describe, expect, it, vi } from "vitest"
import { WalletError } from "@obsidion/core/errors"
import type { CardRow, CosignBody, VaultFigures } from "@obsidion/front-core/headless"
import { units } from "../../src/card/cardSetup"
import type { CardConfig } from "../../src/card/cardConfig"
import type { CardChain, ChainVault, SentTx } from "../../src/flows/card/cardChain"
import { openCardFlow, type CardFlowDeps } from "../../src/flows/card/cardFlow"

const U = 10n ** 18n
const config: CardConfig = {
  cardApiUrl: "http://card",
  vaultApiUrl: "http://vault",
  system: {
    batcher: "0x1",
    signerRegistry: "0x2",
    cosignerRegistry: "0x3",
    maxNote: String(1000n * U),
  },
  senders: [],
  signerImages: [],
  defaultCaps: { perTx: String(100n * U), perDay: String(300n * U) },
  managerKey: "ab".repeat(32),
}

const refusal = (status: number, error: string, extra: Record<string, string> = {}) =>
  new WalletError("cardService.refused", error, {
    data: { status: String(status), error, ...extra },
  })

const cardRow = (over: Partial<CardRow> = {}): CardRow => ({
  card_id: "card-1",
  status: "active",
  provider_target: "active",
  provider_applied: "active",
  issued_at: "2026-12-01",
  registration: null,
  vault: null,
  locked: false,
  ...over,
})

const figures: VaultFigures = {
  vault: "0xva17",
  depositedUnits: String(50n * U),
  cardCreditUnits: "0",
  availableToWithdrawUnits: String(50n * U),
  availableToSpendUnits: String(50n * U),
  pendingPurchases: [],
  heldReasons: [],
  depositsBecomeAvailable: [],
  updatedAt: "now",
}

const vault: ChainVault = {
  address: "0xva17",
  deposits: 50n * U,
  credit: 0n,
  caps: { perTx: 100n * U, perDay: 300n * U },
  requests: [],
  cards: [],
}

/** A world the fakes share: the Card API's rows and the chain's Vault. */
function world() {
  const w = {
    application: "none" as "none" | "pending" | "approved" | "denied",
    cards: [] as CardRow[],
    created: false,
    sent: [] as string[],
    calls: [] as string[],
    withdrawError: undefined as unknown,
    loadError: undefined as unknown,
  }
  const tx = (name: string): SentTx => {
    w.sent.push(name)
    return { txHash: Promise.resolve(`0x${name}`), mined: Promise.resolve() }
  }
  const chain: CardChain = {
    findVaults: async () => (w.created ? [{ index: 0, address: "0xva17" }] : []),
    isCreated: async () => w.created,
    read: async () => vault,
    requestId: async (index, generation) => `req-${index}-${generation}`,
    create: async (_i, args) => {
      w.created = true
      expect(args.perTx).toBe(100n * U)
      return tx("create")
    },
    registration: async (_i, managerKey) => ({
      vault: "0xva17",
      controller: "0xacc",
      salt: "42",
      keysCiphertext: `box:${managerKey}`,
    }),
    deposit: async (_i, amount) => tx(`deposit:${amount}`),
    withdrawCosigned: async (_i, cosign) => tx(`withdraw:${cosign.amountUnits}`),
    requestWithdrawal: async (_i, amount) => tx(`request:${amount}`),
    executeWithdrawal: async () => tx("execute"),
    setCaps: async (_i, a, b) => tx(`caps:${a}:${b}`),
    replaceCard: async (_i, from, to) => tx(`replace:${from}:${to}`),
  }
  const client: CardFlowDeps["client"] = {
    apply: async () => {
      w.calls.push("apply")
      w.application = "pending"
      return { status: "pending" }
    },
    application: async () => {
      if (w.loadError) throw w.loadError
      if (w.application === "none") throw refusal(404, "no_application")
      return { status: w.application }
    },
    issueCard: async (requestId, replaces) => {
      w.calls.push(`issue:${requestId}:${replaces ?? ""}`)
      if (replaces)
        w.cards = w.cards.map((c) => (c.card_id === replaces ? { ...c, status: "cancelled" } : c))
      const card = cardRow({ card_id: `card-${w.cards.length + 1}` })
      w.cards = [...w.cards, card]
      return { cardId: card.card_id }
    },
    cards: async () => w.cards,
    lock: async (id) => {
      w.calls.push(`lock:${id}`)
      w.cards = w.cards.map((c) => (c.card_id === id ? { ...c, locked: true } : c))
      return { locked: true, providerApplied: true }
    },
    unlock: async (id) => {
      w.calls.push(`unlock:${id}`)
      w.cards = w.cards.map((c) => (c.card_id === id ? { ...c, locked: false } : c))
      return { locked: false, providerApplied: true }
    },
    details: async () => ({}),
    config: async () => ({ vaultManagerPublicKey: "cd".repeat(32) }),
    register: async (id, body) => {
      w.calls.push(`register:${id}:${body.keysCiphertext}`)
      w.cards = w.cards.map((c) => (c.card_id === id ? { ...c, registration: "registered" } : c))
      return { status: "registered" }
    },
    vault: async () => figures,
    withdraw: async (_v, amount) => {
      if (w.withdrawError) throw w.withdrawError
      const body: CosignBody = {
        vault: "0xva17",
        amountUnits: amount.toString(),
        expiry: 100,
        nonce: "9",
        signature: { s: "a", e: "b" },
        signerPublicKey: { x: "1", y: "2" },
      }
      return body
    },
    history: async () => ({ approvals: [], vaultTxs: [], shortfalls: [] }),
    vaults: async () => [],
  }
  const operations: string[] = []
  const deps: CardFlowDeps = {
    config,
    client,
    chain: async () => chain,
    run: async (summary, fn) => {
      operations.push(summary)
      return fn({
        operationId: "op",
        describe: () => {},
        transfer: async () => {},
        sent: async (hash) => void w.calls.push(`op.sent:${hash}`),
        leaveToChain: () => {},
      })
    },
    now: () => 0,
    cancelled: (err) => err instanceof WalletError && err.code === "aborted",
  }
  return { w, deps, operations }
}

const kyc = {
  firstName: "A",
  lastName: "B",
  birthDate: "1990-01-01",
  email: "a@b.c",
  country: "US",
  address: "1 Main",
  city: "X",
  postalCode: "1",
}

describe("card flow setup", () => {
  it("walks from no application to a registered card", async () => {
    const { w, deps } = world()
    const flow = openCardFlow(deps)
    await flow.refresh()
    expect(flow.state.get().facts.application).toBe("none")

    await flow.apply(kyc, true)
    expect(flow.state.get().facts.application).toBe("pending")

    w.application = "approved"
    await flow.refresh()
    await flow.next()
    expect(w.calls).toContain("issue:req-0-0:")

    await flow.next()
    expect(w.sent).toEqual(["create"])
    expect(w.calls).toContain("op.sent:0xcreate")
    expect(w.calls).toContain(`register:card-1:box:${"cd".repeat(32)}`)

    const state = flow.state.get()
    expect(state.phase).toBe("ready")
    expect(state.vault?.address).toBe("0xva17")
    expect(state.figures?.depositedUnits).toBe(String(50n * U))
    expect(state.busy).toBeUndefined()
  })

  it("does not apply without the disclosures accepted", async () => {
    const { w, deps } = world()
    const flow = openCardFlow(deps)
    await flow.apply(kyc, false)
    expect(w.calls).not.toContain("apply")
    expect(flow.state.get().failure).toEqual({ kind: "consent" })
  })

  it("registers a card whose Vault exists but whose registration is missing", async () => {
    const { w, deps } = world()
    w.application = "approved"
    w.cards = [cardRow()]
    w.created = true
    const flow = openCardFlow(deps)
    await flow.refresh()
    await flow.next()
    expect(w.sent).toEqual([])
    expect(w.calls).toContain(`register:card-1:box:${"cd".repeat(32)}`)
  })

  it("shows a failed load as failed, not empty", async () => {
    const { w, deps } = world()
    w.loadError = refusal(503, "paused")
    const flow = openCardFlow(deps)
    await flow.refresh()
    expect(flow.state.get().phase).toBe("failed")
  })
})

describe("card flow with a registered card", () => {
  async function ready() {
    const made = world()
    made.w.application = "approved"
    made.w.cards = [cardRow({ registration: "registered" })]
    made.w.created = true
    const flow = openCardFlow(made.deps)
    await flow.refresh()
    return { ...made, flow }
  }

  it("locks and unlocks the card", async () => {
    const { flow, w } = await ready()
    await flow.lock("card-1")
    expect(flow.state.get().facts.cards[0]?.locked).toBe(true)
    await flow.unlock("card-1")
    expect(flow.state.get().facts.cards[0]?.locked).toBe(false)
    expect(w.calls).toEqual(expect.arrayContaining(["lock:card-1", "unlock:card-1"]))
  })

  it("funds the Vault in one transaction of the typed amount", async () => {
    const { flow, w, operations } = await ready()
    await flow.fund("25.50")
    expect(w.sent).toEqual([`deposit:${25n * U + U / 2n}`])
    expect(operations).toHaveLength(1)
    expect(operations[0]?.startsWith(units(25n * U + U / 2n))).toBe(true)
  })

  it("refuses an amount that is not a dollar figure", async () => {
    const { flow, w } = await ready()
    await flow.fund("lots")
    expect(w.sent).toEqual([])
    expect(flow.state.get().failure).toEqual({ kind: "amount" })
  })

  it("withdraws fast with the co-signature", async () => {
    const { flow, w } = await ready()
    await flow.withdrawNow("10")
    expect(w.sent).toEqual([`withdraw:${10n * U}`])
  })

  it("shows how much a refused co-signature could release", async () => {
    const { flow, w } = await ready()
    w.withdrawError = refusal(409, "INSUFFICIENT_FUNDS", { availableUnits: String(4n * U) })
    await flow.withdrawNow("10")
    expect(w.sent).toEqual([])
    const failure = flow.state.get().failure
    expect(failure?.kind).toBe("refused")
    if (failure?.kind === "refused") expect(failure.refusal.availableUnits).toBe(String(4n * U))
  })

  it("refuses a fast withdrawal above the note limit", async () => {
    const { flow, w } = await ready()
    await flow.withdrawNow("2000")
    expect(w.sent).toEqual([])
    expect(flow.state.get().failure).toEqual({ kind: "overNote", max: 1000n * U })
  })

  it("requests an independent withdrawal and later takes the funds", async () => {
    const { flow, w } = await ready()
    await flow.requestWithdrawal("5")
    await flow.executeWithdrawal()
    expect(w.sent).toEqual([`request:${5n * U}`, "execute"])
  })

  it("changes the caps", async () => {
    const { flow, w } = await ready()
    await flow.setCaps("50", "200")
    expect(w.sent).toEqual([`caps:${50n * U}:${200n * U}`])
  })

  it("replaces the card on the same Vault and registers the new one", async () => {
    const { flow, w } = await ready()
    await flow.replaceCard()
    expect(w.calls).toContain("issue:req-0-1:card-1")
    expect(w.sent).toEqual(["replace:card-1:card-2"])
    expect(w.calls).toContain(`register:card-2:box:${"cd".repeat(32)}`)
    expect(
      flow.state
        .get()
        .facts.cards.filter((c) => c.status === "active")
        .map((c) => c.card_id),
    ).toEqual(["card-2"])
  })

  it("finds the Vaults from the chain", async () => {
    const { flow } = await ready()
    await flow.recover()
    expect(flow.state.get().found).toEqual([{ index: 0, address: "0xva17" }])
  })

  it("keeps a user's closed passkey prompt quiet", async () => {
    const { flow, deps } = await (async () => {
      const made = await ready()
      made.deps.run = async () => {
        throw new WalletError("aborted")
      }
      return made
    })()
    await flow.fund("5")
    expect(flow.state.get().failure).toBeUndefined()
    expect(flow.state.get().busy).toBeUndefined()
    void deps
  })

  it("shows a failed transaction beside the figures", async () => {
    const { flow, deps } = await ready()
    deps.run = vi.fn().mockRejectedValue(new Error("reverted"))
    await flow.fund("5")
    expect(flow.state.get().failure).toEqual({ kind: "other", detail: "reverted" })
    expect(flow.state.get().phase).toBe("ready")
  })

  it("runs one command at a time", async () => {
    const { flow, w } = await ready()
    await Promise.all([flow.fund("1"), flow.fund("2")])
    expect(w.sent).toHaveLength(1)
  })
})
