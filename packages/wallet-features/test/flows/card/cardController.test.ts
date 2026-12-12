/**
 * The card tab's controller over a fake client: each action calls the client, reloads the view,
 * and reports a failure as a notice. The client's own calls are tested in front-core.
 */
import { describe, expect, it } from "vitest"
import {
  CardStateError,
  WithdrawalRefused,
  type CardClient,
  type CardStatus,
} from "@obsidion/front-core/headless"
import { formatCents } from "../../../src/card/cardFormat"
import { createCardController } from "../../../src/flows/card/cardController"
import { CardUnavailable, type CardSession } from "../../../src/flows/card/cardWiring"

const program = {
  cardApiUrl: "https://card.example",
  registry: "0x1",
  settlementAccount: "0x2",
  operatorAccount: "0x3",
  rateCap: "1",
  userChangeDelay: 3600,
  exitDelay: 86_400,
  perTxnCap: "1",
  perDayCap: "1",
}

const balances = {
  availableCents: 5000n,
  withdrawableCents: 4000n,
  creditCents: 0n,
  pendingCents: 1000n,
  reservedCents: 0n,
  shortfallCents: 0n,
  tokensCents: 5000n,
}

function status(over: Partial<CardStatus> = {}): CardStatus {
  return {
    vault: "0xvault",
    application: "none",
    applicationReason: undefined,
    card: undefined,
    balances,
    ...over,
  }
}

type Calls = (string | bigint)[][]

function fakeClient(
  over: { hasVault?: boolean; status?: () => CardStatus; failWith?: unknown } = {},
) {
  const calls: Calls = []
  let vault = over.hasVault === false ? undefined : { address: "0xvault" }
  const run = (name: string) => async () => {
    calls.push([name])
    if (over.failWith) throw over.failWith
  }
  const client = {
    get vault() {
      return vault
    },
    find: async () => {
      calls.push(["find"])
      return vault
    },
    setUp: async () => {
      calls.push(["setUp"])
      vault = { address: "0xvault" }
      return vault
    },
    status: async () => (over.status ? over.status() : status()),
    limits: async () => ({
      caps: { perTxnCents: 500n, perDayCents: 1000n, pending: undefined },
      controllerPending: false,
      exit: undefined,
    }),
    history: async () => ({ transactions: [], declines: [] }),
    apply: async (_identity: unknown, termsAcceptedAt: string) => {
      calls.push(["apply", termsAcceptedAt])
      if (over.failWith) throw over.failWith
      return "received"
    },
    attachCard: async (id: string) => {
      calls.push(["attachCard", id])
    },
    lock: run("lock"),
    unlock: run("unlock"),
    replace: run("replace"),
    fund: async (cents: bigint) => {
      calls.push(["fund", cents])
      if (over.failWith) throw over.failWith
    },
    withdrawFast: async (cents: bigint) => {
      calls.push(["withdrawFast", cents])
      if (over.failWith) throw over.failWith
    },
    requestExit: async (cents: bigint) => void calls.push(["requestExit", cents]),
    cancelExit: run("cancelExit"),
    exit: run("exit"),
    requestCaps: async (a: bigint, b: bigint) => void calls.push(["requestCaps", a, b]),
    dispute: async (id: string) => void calls.push(["dispute", id]),
    recoverVault: async (from: string, to: string) => (
      calls.push(["recoverVault", from, to]), from
    ),
    requestController: async (to: string) => void calls.push(["requestController", to]),
    secrets: async () => ({ ok: true }),
  }
  return { client: client as unknown as CardClient, calls }
}

const session = {
  page: { now: () => Date.parse("2026-03-01T00:00:00Z"), config: { features: {} } },
} as unknown as CardSession

function controller(fake: ReturnType<typeof fakeClient>) {
  return createCardController({
    session,
    open: async () => ({ client: fake.client, program }),
  })
}

const ready = (c: ReturnType<typeof controller>) => {
  const v = c.view.get()
  if (v.phase !== "ready") throw new Error(`expected ready, got ${v.phase}`)
  return v
}

describe("loading the tab", () => {
  it("shows the Vault's status and limits once the client opens", async () => {
    const c = controller(fakeClient())
    expect(c.view.get().phase).toBe("loading")
    await c.load()
    const v = ready(c)
    expect(v.status.balances.availableCents).toBe(5000n)
    expect(v.limits?.caps.perTxnCents).toBe(500n)
    expect(v.changeDelay).toBe(3600n)
    expect(v.exitDelay).toBe(86_400n)
  })

  it("finds the Vault of a new device by its derived address before it asks for a set-up", async () => {
    const fake = fakeClient()
    await controller(fake).load()
    expect(fake.calls).toEqual([])
    const missing = fakeClient({ hasVault: false })
    const c = controller(missing)
    await c.load()
    expect(missing.calls).toEqual([["find"]])
    expect(c.view.get().phase).toBe("setup")
  })

  it("says why the tab is unavailable when the session cannot open it", async () => {
    const c = createCardController({
      session,
      open: async () => {
        throw new CardUnavailable("no_program")
      },
    })
    await c.load()
    expect(c.view.get()).toEqual({ phase: "unavailable", reason: "no_program" })
  })

  it("reports an unexpected failure as unavailable with an error reason", async () => {
    const c = createCardController({
      session,
      open: async () => {
        throw new Error("boom")
      },
    })
    await c.load()
    expect(c.view.get()).toEqual({ phase: "unavailable", reason: "error" })
  })
})

describe("setting up", () => {
  it("deploys the Vault and then shows its status", async () => {
    const fake = fakeClient({ hasVault: false })
    const c = controller(fake)
    await c.load()
    await c.setUp()
    expect(fake.calls).toContainEqual(["setUp"])
    expect(c.view.get().phase).toBe("ready")
  })
})

describe("actions", () => {
  it("applies with the page time as the terms time", async () => {
    const fake = fakeClient()
    const c = controller(fake)
    await c.load()
    await c.apply({ prove: async () => ({}) })
    expect(fake.calls).toEqual([["apply", "2026-03-01T00:00:00.000Z"]])
  })

  it("attaches the issued card the Card System lists", async () => {
    const card = {
      cardId: "c1",
      last4: "4242",
      status: "issued" as const,
      userLocked: false,
      providerLocked: false,
      systemLocked: false,
    }
    const fake = fakeClient({ status: () => status({ application: "approved", card }) })
    const c = controller(fake)
    await c.load()
    await c.attach()
    expect(fake.calls).toEqual([["attachCard", "c1"]])
  })

  it("locks an unlocked card and unlocks a locked one", async () => {
    const card = (userLocked: boolean) => ({
      cardId: "c1",
      last4: "4242",
      status: "active" as const,
      userLocked,
      providerLocked: false,
      systemLocked: false,
    })
    let locked = false
    const fake = fakeClient({ status: () => status({ card: card(locked) }) })
    const c = controller(fake)
    await c.load()
    await c.toggleLock()
    locked = true
    await c.load()
    await c.toggleLock()
    expect(fake.calls).toEqual([["lock"], ["unlock"]])
  })

  it("turns dollars into cents for funding, withdrawing and limits", async () => {
    const fake = fakeClient()
    const c = controller(fake)
    await c.load()
    await c.fund("12.5")
    await c.withdrawFast("3")
    await c.requestExit("0.07")
    await c.requestCaps("20", "100.10")
    expect(fake.calls).toEqual([
      ["fund", 1250n],
      ["withdrawFast", 300n],
      ["requestExit", 7n],
      ["requestCaps", 2000n, 10010n],
    ])
  })

  it("refuses an amount that is not above zero before it calls the client", async () => {
    const fake = fakeClient()
    const c = controller(fake)
    await c.load()
    for (const bad of ["", "0", "abc", "1.234", "-1"]) await c.fund(bad)
    expect(fake.calls).toEqual([])
    const v = ready(c)
    expect(v.notice).toBeTruthy()
    expect(v.busy).toBeUndefined()
  })

  it("loads the history into the view", async () => {
    const c = controller(fakeClient())
    await c.load()
    expect(ready(c).history).toBeUndefined()
    await c.loadHistory()
    expect(ready(c).history).toEqual({ transactions: [], declines: [] })
  })

  it("runs the slow withdrawal, the dispute and the recovery calls", async () => {
    const fake = fakeClient()
    const c = controller(fake)
    await c.load()
    await c.cancelExit()
    await c.payExit()
    await c.dispute("t1")
    await c.recover("0xold", "0xnew")
    await c.requestOwner("0xnext")
    expect(fake.calls).toEqual([
      ["cancelExit"],
      ["exit"],
      ["dispute", "t1"],
      ["recoverVault", "0xold", "0xnew"],
      ["requestController", "0xnext"],
    ])
  })
})

describe("failures", () => {
  it("shows how much a refused withdrawal may take, and leaves the card tab ready", async () => {
    const fake = fakeClient({ failWith: new WithdrawalRefused("above_withdrawable", 4000n) })
    const c = controller(fake)
    await c.load()
    await c.withdrawFast("100")
    const v = ready(c)
    expect(v.notice).toContain(formatCents(4000n))
    expect(v.busy).toBeUndefined()
  })

  it("gives a state error its own message", async () => {
    const generic = fakeClient({ failWith: new Error("x") })
    const state = fakeClient({ failWith: new CardStateError("exit_delay") })
    const a = controller(generic)
    const b = controller(state)
    await a.load()
    await b.load()
    await a.payExit()
    await b.payExit()
    expect(ready(b).notice).toBeTruthy()
    expect(ready(b).notice).not.toBe(ready(a).notice)
  })

  it("does nothing after it closes", async () => {
    const fake = fakeClient()
    const c = controller(fake)
    await c.load()
    c.close()
    await c.fund("5")
    expect(fake.calls).toEqual([])
  })
})

describe("the sandbox tools", () => {
  const withProgram = (cardProgram: object) =>
    ({
      page: { now: () => 0, config: { features: { cardProgram } } },
    } as unknown as CardSession)

  it("exist only where the program runs on the test environment", () => {
    const open = async () => ({ client: fakeClient().client, program })
    expect(createCardController({ session, open }).sandbox).toBeUndefined()
    const chain = withProgram({ ...program })
    expect(createCardController({ session: chain, open }).sandbox).toBeUndefined()
    const test = withProgram({ cardApiUrl: "https://a", l2: "test", simUrl: "https://s" })
    expect(createCardController({ session: test, open }).sandbox).toBeDefined()
  })

  it("give the client the same sim that the panel holds", async () => {
    const test = withProgram({ cardApiUrl: "https://a", l2: "test", simUrl: "https://s" })
    let given: unknown
    const c = createCardController({
      session: test,
      open: async (_s, _signal, sim) => {
        given = sim
        return { client: fakeClient().client, program }
      },
    })
    await c.load()
    expect(given).toBe(c.sandbox)
  })
})
