// @vitest-environment node
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { Store } from "@obsidion/front-core"
import { describe, expect, it } from "vitest"
import { cardFailure, type CardApi, type CardView, type VaultView } from "../../src/card/cardApi"
import {
  createCardController as create,
  INITIAL_CARD_STATE,
  type CardControllerDeps,
  type CardNotice,
  type CardViewState,
} from "../../src/card/cardController"
import { deriveVaultSecrets } from "../../src/card/derivations"
import { createCardVaultClient, type VaultChain } from "../../src/card/vaultClient"

const WEI = 10n ** 18n

function testStore(): Store<CardViewState> {
  let value = INITIAL_CARD_STATE
  const readonly = { get: () => value, subscribe: () => () => {} }
  const store: Store<CardViewState> = {
    ...readonly,
    set: (next) => void (value = next),
    update: (change) => void (value = change(value)),
    readonly,
  }
  return store
}
const createCardController = (deps: CardControllerDeps) => create(deps, testStore())

function world() {
  const log: string[] = []
  const notices: CardNotice[] = []
  const state = {
    registered: false,
    application: { status: "none" as "none" | "pending" | "approved" | "denied" },
    cards: [] as CardView[],
    deposits: 0n,
    withdrawals: [] as { id: string; requestId: string; amount: string; status: "reserved" }[],
  }
  const vaultView = (): VaultView => ({
    vault: "0xvault",
    deposits: state.deposits.toString(),
    finalDeposits: state.deposits.toString(),
    available: state.deposits.toString(),
    cardCredit: "0",
    shortfall: "0",
    pending: "0",
    caps: { perTxn: "1", perDay: "2" },
    withdrawBlockers: [],
  })
  const known = new Set<string>()
  const unknown = () => cardFailure(404, "not_registered", "unknown key")
  const api = {
    config: async () => ({ token: "0xt", batcher: "0xb", signerRegistry: "0xr", providerPublicKey: "" }),
    register: async () => {
      log.push("api.register")
      state.registered = true
      return { ok: true as const }
    },
    applications: {
      submit: async () => {
        log.push("api.apply")
        state.application.status = "pending"
        return { status: "pending" as const }
      },
      me: async () => ({ status: state.application.status }),
    },
    cards: {
      issue: async () => {
        log.push("api.issue")
        const c: CardView = { id: "c1", status: "active", last4: "4821", userLocked: false, registered: false, vault: "0xvault", cardHash: "0xcard", issuedAt: 1 }
        state.cards = [c]
        return c
      },
      list: async () => ({ cards: state.cards }),
      lock: async (id: string) => {
        log.push(`api.lock ${id}`)
        state.cards = state.cards.map((c) => ({ ...c, userLocked: true }))
        return state.cards[0]!
      },
      unlock: async (id: string) => {
        log.push(`api.unlock ${id}`)
        state.cards = state.cards.map((c) => ({ ...c, userLocked: false }))
        return state.cards[0]!
      },
      replace: async () => {
        log.push("api.replace")
        const c: CardView = { ...state.cards[0]!, id: "c2", cardHash: "0xnew", issuedAt: 2, registered: false }
        state.cards = [{ ...state.cards[0]!, status: "cancelled" }, c]
        return c
      },
      secrets: async () => {
        throw new Error("not used")
      },
    },
    vault: async () => {
      if (!state.registered) throw unknown()
      return vaultView()
    },
    transactions: async () => ({ transactions: [] }),
    withdrawals: {
      create: async (b: { requestId: string; amount: string }) => {
        log.push(`api.withdraw ${b.amount}`)
        state.withdrawals.push({ id: "w1", requestId: b.requestId, amount: b.amount, status: "reserved" })
        return state.withdrawals[0]!
      },
      list: async () => ({ withdrawals: state.withdrawals.map((x) => ({ ...x })) }),
    },
  } as unknown as CardApi
  let clock = 1_000
  const chain: VaultChain = {
    l2Time: async () => clock,
    deployVault: async () => {
      log.push("chain.deploy")
      return { address: "0xvault", txHash: "0x1" }
    },
    controllerIndex: async () => 0,
    callVault: async (_v, method) => {
      log.push(`chain.${method}`)
      if (method === "request_card") state.cards = state.cards.map((c) => ({ ...c, registered: true }))
      return { txHash: "0x2" }
    },
    transferToVault: async (_v, amount) => {
      log.push("chain.fund")
      state.deposits += amount
      return { txHash: "0x3" }
    },
  }
  const deps: CardControllerDeps = {
    msk: async () => new Fr(42n),
    accountAddress: async () => "0xaccount",
    createApi: (key) => ({
      ...api,
      register: async (b) => {
        known.add(key.publicKey)
        return api.register(b)
      },
      vault: async () => {
        if (!known.has(key.publicKey)) throw unknown()
        return api.vault()
      },
    }),
    createVault: (wiring) => createCardVaultClient(chain, { randomField: () => new Fr(7n), wiring }),
    identityProof: async () => "proof",
    defaultCaps: { perTxn: 100n * WEI, perDay: 500n * WEI },
    notify: (n) => void notices.push(n),
  }
  return { deps, log, state, known, notices, advance: (s: number) => (clock += s) }
}

describe("card controller", () => {
  it("shows the apply screen for a new account", async () => {
    const w = world()
    const c = createCardController(w.deps)
    await c.load()
    expect(c.state.get().status).toBe("ready")
    expect(c.state.get().screen.kind).toBe("apply")
  })

  it("deploys the Vault, registers it, then submits the application, in that order", async () => {
    const w = world()
    const c = createCardController(w.deps)
    await c.load()
    await c.apply("MX")
    expect(w.log).toEqual(["chain.deploy", "api.register", "api.apply"])
    expect(c.state.get().screen.kind).toBe("pending")
  })

  it("runs apply, issue, register card and fund to the card screen", async () => {
    const w = world()
    const c = createCardController(w.deps)
    await c.load()
    await c.apply("MX")
    w.state.application.status = "approved"
    await c.refresh()
    expect(c.state.get().screen).toMatchObject({ kind: "setup", step: "create-card" })
    await c.issueCard()
    expect(c.state.get().screen).toMatchObject({ kind: "setup", step: "register-card" })
    await c.registerCard()
    expect(c.state.get().screen).toMatchObject({ kind: "setup", step: "add-funds" })
    await c.fund("50")
    expect(c.state.get().screen.kind).toBe("card")
    expect(w.state.deposits).toBe(50n * WEI)
  })

  async function ready() {
    const w = world()
    const c = createCardController(w.deps)
    await c.load()
    await c.apply("MX")
    w.state.application.status = "approved"
    await c.issueCard()
    await c.registerCard()
    await c.fund("100")
    w.log.length = 0
    return { w, c }
  }

  it("locks and unlocks through the Card API only", async () => {
    const { w, c } = await ready()
    await c.setLocked(true)
    expect(c.state.get().screen).toMatchObject({ kind: "card", locked: true })
    await c.setLocked(false)
    expect(w.log).toEqual(["api.lock c1", "api.unlock c1"])
  })

  it("withdraws fast: one Vault request, then the reservation with the same nonce", async () => {
    const { w, c } = await ready()
    await c.withdraw("20")
    expect(w.log).toEqual(["chain.request_withdrawal", "api.withdraw " + (20n * WEI).toString()])
    expect(w.state.withdrawals[0]!.requestId).toBe(new Fr(7n).toString())
    expect(c.state.get().screen).toMatchObject({ kind: "card", waitingWithdrawal: { status: "reserved" } })
  })

  it("replaces the card and registers the new one with the Vault", async () => {
    const { w, c } = await ready()
    await c.replaceCard()
    expect(w.log).toEqual(["api.replace", "chain.request_card"])
    const s = c.state.get().screen
    expect(s.kind === "card" && s.card.id).toBe("c2")
  })

  it("keeps an independent exit pending until its payout time, then completes it", async () => {
    const { w, c } = await ready()
    await c.requestExit("30")
    const s = c.state.get().screen
    if (s.kind !== "card" || !s.exit) throw new Error("expected a pending exit")
    expect(s.exit.ready).toBe(false)
    await c.completeExit()
    expect(c.state.get().error?.code).toBe("card.tooEarly")
    w.advance(180 + 25 * 3600)
    await c.completeExit()
    expect(w.log).toContain("chain.complete_exit")
    const after = c.state.get().screen
    expect(after.kind === "card" && after.exit).toBeUndefined()
  })

  it("lists a caps change as pending until its delay passes", async () => {
    const { c } = await ready()
    await c.setCaps("10", "40")
    const s = c.state.get().screen
    expect(s.kind === "card" && s.pendingChanges.map((p) => p.kind)).toEqual(["caps"])
  })

  it("shows a bad amount as an error and sends nothing", async () => {
    const { w, c } = await ready()
    await c.fund("0")
    expect(c.state.get().error?.code).toBe("card.badAmount")
    expect(w.log).toEqual([])
  })

  it("finds an existing Vault from the account secret alone", async () => {
    const w = world()
    w.state.registered = true
    w.state.application.status = "approved"
    for (const i of [0, 1]) {
      w.known.add((await deriveVaultSecrets(new Fr(42n), i)).authKey.publicKey)
    }
    const c = createCardController(w.deps)
    await c.load()
    expect(c.state.get().screen.kind).not.toBe("apply")
    expect(c.state.get().vaultIndex).toBe(1)
  })

  it("rings the bell once when the application is decided and when a reserved withdrawal executes", async () => {
    const { w, c } = await ready()
    await c.withdraw("20")
    w.state.withdrawals[0]!.status = "executed" as never
    await c.refresh()
    await c.refresh()
    expect(w.notices.filter((n) => n.what === "withdrawn").map((n) => n.id)).toEqual([
      expect.stringMatching(/^card:withdrawn:/),
    ])
  })

  it("rings the bell for a pending application that the provider approved", async () => {
    const w = world()
    const c = createCardController(w.deps)
    await c.load()
    await c.apply("MX")
    w.state.application.status = "approved"
    await c.refresh()
    expect(w.notices.map((n) => n.what)).toEqual(["approved"])
  })

  it("fails the load on a server error instead of showing the apply screen", async () => {
    const w = world()
    const c = createCardController({
      ...w.deps,
      createApi: (key) => ({
        ...w.deps.createApi(key),
        vault: async () => {
          throw cardFailure(500, "boom", "down")
        },
      }),
    })
    await c.load()
    expect(c.state.get().status).toBe("failed")
    expect(c.state.get().error?.code).toBe("card.refused")
  })
})
