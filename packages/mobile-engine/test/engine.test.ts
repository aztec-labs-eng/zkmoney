import { TxStatus } from "@aztec-labs/stdlib/tx"
import { createPace } from "@obsidion/core/cadence"
import { bestEffort, WalletError } from "@obsidion/core/errors"
import { ProvingStage } from "@obsidion/core/types"
import {
  createOperations,
  createProver,
  memoryBackend,
  memoryStore,
  openDatabase,
  queries,
  type ReadonlyStore,
} from "@obsidion/front-core"
import { NoWalletForPasskeyError, bytesToHex, encodeUserHandle } from "@obsidion/passkey-web"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  createEngine,
  type BootedWallet,
  type DepositPass,
  type Engine,
  type EngineDeps,
  type FoundAccount,
  type OpenedAccount,
} from "../src/app/engine"
import { createLifecycle } from "../src/app/lifecycle"
import { createPasskey } from "../src/app/passkeyCreation"
import { serve, type PageEntry } from "../src/app/serve"
import type { AccountActivity } from "../src/app/activity"
import type {
  ActivityItem,
  AppEvent,
  EngineActivity,
  EngineContacts,
  EngineState,
  PasskeyAssertion,
} from "../src/protocol"
import { read, registration } from "./support/passkeyAnswers"

const ROLLUP = "0xa85233c63b9ee964add6f2cffe00fd84eb32338f"
const BLOCK = 42
const ADDRESS = `0x${"1f".repeat(32)}`
/** More base units than a JSON number holds. */
const ATOMIC = 2n ** 64n + 1n
const DAI = { atomic: ATOMIC.toString(), decimals: 18, symbol: "DAI" }
const ASSERTION: PasskeyAssertion = {
  credentialId: "id",
  authenticatorData: "00",
  clientDataJSON: "7b7d",
  signature: "30",
}
const SIGN_IN = JSON.stringify(ASSERTION)

const SENT = { txHash: "0x01" }
const PAYLINK = { txHash: "0x02", url: "https://wallet.test/link#a" }
const REQUEST_LINK = { url: "https://wallet.test/pay/ada#b" }

const NOTHING_YET: EngineActivity = { items: [], complete: true }
const NOBODY: EngineContacts = { all: [], recent: [], complete: true }

const activity = (list: ReadonlyStore<EngineActivity>, scan = () => {}): AccountActivity => ({
  scan: () => Promise.resolve((scan(), true)),
  links: () => Promise.resolve(true),
  list,
  transactions: memoryStore({ records: [], loaded: true, failed: false }).readonly,
})

const operations = () => createOperations({ db: openDatabase(memoryBackend()), now: Date.now })
/** A node whose receipts put every transaction in a block. */
const inBlock = { getTxReceipt: () => Promise.resolve({ blockNumber: BLOCK }) } as never

const account = (over: Partial<OpenedAccount> = {}): OpenedAccount => ({
  address: ADDRESS,
  operations: operations(),
  node: inBlock,
  activity: activity(memoryStore(NOTHING_YET).readonly),
  contacts: {
    list: memoryStore(NOBODY).readonly,
    addContact: () => Promise.resolve("added"),
    renameContact: () => Promise.resolve(null),
    removeContact: () => Promise.resolve(null),
  },
  replayDeposits: () => Promise.resolve("stored"),
  balance: () => Promise.resolve({ atomic: ATOMIC, symbol: "DAI", decimals: 18 }),
  findTag: ({ tag }) => Promise.resolve({ tag, payable: true }),
  send: () => Promise.resolve(SENT),
  createPaylink: () => Promise.resolve(PAYLINK),
  createRequestLink: () => Promise.resolve(REQUEST_LINK),
  included: () => Promise.resolve(),
  ...over,
})

const found = (held = account(), stale = false): FoundAccount => ({
  stale,
  open: () => Promise.resolve(held),
})

const booted = (over: Partial<BootedWallet> = {}): BootedWallet => ({
  store: "opfs",
  rollupAddress: ROLLUP,
  identity: "l1",
  blockNumber: () => Promise.resolve(BLOCK),
  find: () => Promise.resolve(found()),
  stop: () => Promise.resolve(),
  ...over,
})

/** A wallet whose sign-in opens `held`. */
const holding = (held: OpenedAccount) => () =>
  Promise.resolve(booted({ find: () => Promise.resolve(found(held)) }))

const facts = {
  build: "2026-11-11T22:00",
  network: "sandbox",
  threads: true,
  prover: "wasm",
} as const
/** The facts as the page posts them. */
const posted = { protocol: 1, ...facts } as const

/** A page with no app to ask for a passkey, as in a plain browser. */
const BROWSER: Pick<EngineDeps, "ceremony" | "createPasskey"> = {
  ceremony: undefined,
  createPasskey: (ceremony, name) =>
    createPasskey(ceremony, { rpId: "localhost", name, userAgent: "test" }),
}

/** The engine with its states as the app hears them. */
function running(
  boot: () => Promise<BootedWallet>,
  removeData: () => Promise<void> = () => Promise.resolve(),
) {
  const pace = createPace()
  /** Each time the page told the app its work began, true, and that the last of it ended. */
  const holds: boolean[] = []
  const lifecycle = createLifecycle(pace, (held) => holds.push(held))
  const { visible } = lifecycle
  const now = Date.now
  let reloads = 0
  const gate = createProver({ now })
  const engine = createEngine({
    ...facts,
    gate,
    boot,
    query: queries({ pace, visible, now }),
    lifecycle,
    runtime: {
      db: openDatabase(memoryBackend()),
      visible,
      pace,
      now,
      sinceLoad: () => performance.now(),
    },
    removeData,
    reload: () => void reloads++,
    ...BROWSER,
  })
  const states: EngineState[] = []
  const scope: { zkmEngine?: PageEntry } = {}
  const stop = serve(engine, scope, (state) => states.push(state))
  const settled = () => vi.waitFor(() => expect(states.at(-1)?.wallet).not.toBe("loading"))
  const request = async (method: string, params = "null") =>
    JSON.parse(await scope.zkmEngine!.request(method, params)) as unknown
  const balance = () => states.at(-1)?.account?.balance
  const hear = (event: AppEvent) => scope.zkmEngine!.lifecycle(event)
  return {
    engine,
    gate,
    states,
    stop,
    settled,
    request,
    balance,
    hear,
    holds,
    reloads: () => reloads,
  }
}

let open: { engine: Engine; stop: () => void } | undefined
afterEach(() => {
  open?.stop()
  open?.engine.close()
  open = undefined
  vi.useRealTimers()
})

describe("engine state", () => {
  it("tells the app the wallet is loading, then where it runs", async () => {
    const page = (open = running(() => Promise.resolve(booted())))
    await page.settled()
    expect(page.states).toEqual([
      { ...posted, wallet: "loading" },
      { ...posted, wallet: "ready", store: "opfs", rollupAddress: ROLLUP, identity: "l1" },
    ])
  })

  it("reports a failed boot by its code and boots again after the backoff", async () => {
    vi.useFakeTimers()
    const boots = [
      () => Promise.reject(new WalletError("config.invalid")),
      () => Promise.resolve(booted()),
    ]
    const page = (open = running(() => boots.shift()!()))
    await vi.advanceTimersByTimeAsync(0)
    expect(page.states.at(-1)).toEqual({
      ...posted,
      wallet: "failed",
      failure: { code: "config.invalid" },
    })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(page.states.at(-1)?.wallet).toBe("ready")
  })
})

describe("engine account", () => {
  it("shows the account and its balance, complete while the last pass stored every deposit", async () => {
    vi.useFakeTimers()
    let endFirst!: (pass: DepositPass) => void
    const passes: Promise<DepositPass>[] = [
      new Promise((resolve) => (endFirst = resolve)),
      Promise.resolve("settling"),
      Promise.resolve("stored"),
      Promise.resolve("short"),
    ]
    const held = account({
      tag: "ada",
      replayDeposits: () => passes.shift() ?? Promise.resolve("stored"),
    })
    const page = (open = running(holding(held)))
    await vi.advanceTimersByTimeAsync(0)
    expect(await page.request("signIn", SIGN_IN)).toEqual({
      ok: true,
      value: { address: ADDRESS, tag: "ada" },
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(page.states.at(-1)?.account).toEqual({
      address: ADDRESS,
      tag: "ada",
      balance: { ...DAI, complete: false },
      activity: NOTHING_YET,
      contacts: NOBODY,
    })
    // A pass that fell short is tried again, and one that waits on L2 looks again within a minute.
    endFirst("short")
    await vi.advanceTimersByTimeAsync(20_000)
    expect(page.balance()).toEqual({ ...DAI, complete: false })
    await vi.advanceTimersByTimeAsync(20_000)
    expect(page.balance()).toEqual({ ...DAI, complete: true })
    // The pass a minute later falls short, so a deposit may be missing again.
    await vi.advanceTimersByTimeAsync(50_000)
    expect(page.balance()).toEqual({ ...DAI, complete: false })
  })

  it.each([
    { name: "on the first pass", storingPass: 1, readFails: false },
    // The balance stays unread through the pass after it, which finds nothing new to store.
    { name: "on a later pass, with the balance unread", storingPass: 2, readFails: true },
  ])(
    "calls no balance complete over a figure older than a deposit stored $name",
    async ({ storingPass, readFails }) => {
      vi.useFakeTimers()
      let passes = 0
      let stored = false
      let failing = false
      let statesAtStore = Infinity
      const held = account({
        async balance() {
          if (failing) throw new WalletError("balance.unread")
          return { atomic: stored ? 100n : 0n, symbol: "DAI", decimals: 18 }
        },
        async replayDeposits(_signal, reread) {
          passes++
          if (passes > storingPass + 1) failing = false
          if (passes !== storingPass) return "stored"
          stored = true
          failing = readFails
          statesAtStore = page.states.length
          // As the claim does: a balance it cannot read leaves its pass short.
          const read = await bestEffort(
            "balance.unread",
            reread().then(() => true),
          )
          return read ? "stored" : "short"
        },
      })
      const page = running(holding(held))
      open = page
      await vi.advanceTimersByTimeAsync(0)
      await page.request("signIn", SIGN_IN)
      await vi.advanceTimersByTimeAsync(180_000)
      expect(page.balance()).toEqual({ ...DAI, atomic: "100", complete: true })
      const complete = page.states
        .slice(statesAtStore)
        .flatMap((s) => (s.account?.balance?.complete ? [s.account.balance.atomic] : []))
      expect(new Set(complete)).toEqual(new Set(["100"]))
    },
  )

  it("lets a refused sign-in try again, and opens one account for the page's life", async () => {
    const answers = [
      () => Promise.reject(new NoWalletForPasskeyError()),
      () => Promise.resolve(found()),
    ]
    const page = (open = running(() => Promise.resolve(booted({ find: () => answers.shift()!() }))))
    await page.settled()
    expect(await page.request("signIn", SIGN_IN)).toEqual({
      ok: false,
      failure: {
        code: "unknown",
        detail: expect.any(String),
        refusal: { name: "NoWalletForPasskeyError", message: expect.any(String) },
      },
    })
    expect(await page.request("signIn", SIGN_IN)).toMatchObject({ ok: true })
    expect(await page.request("signIn", SIGN_IN)).toMatchObject({
      ok: false,
      failure: { code: "invariant" },
    })
  })

  /** A wallet whose PXE holds another account, then the wallet booted after it. */
  const staleThenFresh = () => {
    const boots = [
      () => Promise.resolve(booted({ find: () => Promise.resolve(found(account(), true)) })),
      holding(account({ tag: "fresh" })),
    ]
    return () => boots.shift()!()
  }
  const fresh = { ok: true, value: { address: ADDRESS, tag: "fresh" } }

  it("empties a PXE that holds another account before it opens this one", async () => {
    let data = "another account's"
    const page = (open = running(staleThenFresh(), async () => void (data = "none")))
    await page.settled()
    expect(await page.request("signIn", SIGN_IN)).toEqual(fresh)
    expect(data).toBe("none")
    expect(page.states.at(-1)).toMatchObject({ wallet: "ready", account: { tag: "fresh" } })
  })

  it("boots the wallet again when the PXE could not be emptied, so a later sign-in can", async () => {
    const removals = [() => Promise.reject(new WalletError("unknown")), () => Promise.resolve()]
    const page = (open = running(staleThenFresh(), () => removals.shift()!()))
    await page.settled()
    expect(await page.request("signIn", SIGN_IN)).toMatchObject({
      ok: false,
      failure: { code: "unknown" },
    })
    expect(await page.request("signIn", SIGN_IN)).toEqual(fresh)
  })

  it.each([
    { name: "answers", removeData: () => Promise.resolve(), reply: { ok: true, value: null } },
    {
      name: "says its delete failed",
      removeData: () => Promise.reject(new WalletError("unknown")),
      reply: { ok: false, failure: { code: "unknown" } },
    },
  ])("a sign-out $name and reloads the page", async ({ removeData, reply }) => {
    const page = (open = running(() => Promise.resolve(booted()), removeData))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    expect(await page.request("signOut")).toEqual(reply)
    expect(page.reloads()).toBe(1)
  })
})

describe("engine payments", () => {
  const PAYMENT = JSON.stringify({ amount: "5", tag: "bob" })
  const IN_FLIGHT = { ok: false, failure: { code: "operation.running" } }

  it.each([
    { method: "findTag", params: '{"tag":"bob"}', value: { tag: "bob", payable: true } },
    { method: "send", params: PAYMENT, value: SENT },
    { method: "createPaylink", params: '{"amount":"5"}', value: PAYLINK },
    { method: "createRequestLink", params: '{"amount":""}', value: REQUEST_LINK },
  ])("$method replies with what the signed-in account made", async ({ method, params, value }) => {
    const page = (open = running(holding(account())))
    await page.settled()
    // No account yet: the request fails at once, where the account's own wait would hold it.
    expect(await page.request(method, params)).toMatchObject({
      ok: false,
      failure: { code: "invariant" },
    })
    await page.request("signIn", SIGN_IN)
    expect(await page.request(method, params)).toEqual({ ok: true, value })
  })

  it("refuses a second payment until the first one's transaction is in a block", async () => {
    let include!: () => void
    const included = new Promise<void>((resolve) => (include = resolve))
    const waits = [included, Promise.resolve()]
    const held = account({ included: () => waits.shift()! })
    const page = (open = running(holding(held)))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    // The node has the first payment, and no block does yet.
    expect(await page.request("send", PAYMENT)).toEqual({ ok: true, value: SENT })
    expect(held.operations.running.get()).toMatchObject([
      { flow: "send", state: "sent", txHash: SENT.txHash },
    ])
    expect(await page.request("createPaylink", '{"amount":"5"}')).toEqual(IN_FLIGHT)
    expect(await page.request("send", PAYMENT)).toEqual(IN_FLIGHT)
    include()
    await vi.waitFor(async () =>
      expect(await page.request("send", PAYMENT)).toEqual({ ok: true, value: SENT }),
    )
  })

  it("refuses a second payment while the first one proves", async () => {
    let take!: () => void
    const taken = new Promise<void>((resolve) => (take = resolve))
    const send = async () => {
      await taken
      return SENT
    }
    const page = (open = running(holding(account({ send }))))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    const first = page.request("send", PAYMENT)
    expect(await page.request("createPaylink", '{"amount":"5"}')).toEqual(IN_FLIGHT)
    take()
    expect(await first).toEqual({ ok: true, value: SENT })
  })

  it("fails what an earlier launch left unsent, and holds payments until what it sent settles", async () => {
    vi.useFakeTimers()
    const earlier = operations()
    const before = async (operationId: string, event: Parameters<typeof earlier.apply>[1]) => {
      await earlier.begin({ operationId, flow: "send", summary: "$1 to @bob" }, 1_000)
      await earlier.apply(operationId, event)
      earlier.release(operationId)
    }
    await before("cut-off", { type: "proving", at: 1_000 })
    await before("on-chain", { type: "sent", txHash: SENT.txHash })
    let receipt: { blockNumber: number } | undefined
    const node = { getTxReceipt: () => Promise.resolve(receipt) } as never
    const page = (open = running(holding(account({ operations: earlier, node }))))
    await vi.advanceTimersByTimeAsync(0)
    await page.request("signIn", SIGN_IN)
    await vi.advanceTimersByTimeAsync(0)
    const record = (id: string) => earlier.view.get().records.find((r) => r.operationId === id)
    expect(record("cut-off")).toMatchObject({ state: "failed", cause: "interrupted" })
    expect(await page.request("send", PAYMENT)).toEqual(IN_FLIGHT)
    receipt = { blockNumber: BLOCK }
    await vi.advanceTimersByTimeAsync(10_000)
    expect(record("on-chain")?.state).toBe("settled")
    expect(await page.request("send", PAYMENT)).toEqual({ ok: true, value: SENT })
  })

  it.each([
    { method: "send", params: PAYMENT, reply: { ok: true, value: SENT } },
    // Its address came with the reply that was lost.
    { method: "createPaylink", params: '{"amount":"5"}', reply: { ok: false } },
  ])(
    "keeps a $method the node took when its reply is lost, and refuses the next payment",
    async ({ method, params, reply }) => {
      const pending = { getTxReceipt: () => Promise.resolve({ status: TxStatus.PENDING }) }
      // The node takes the transaction, and the reply saying so never comes back.
      const lost = (operationId?: string) =>
        page.gate.turn((progress) => {
          progress.stage(ProvingStage.Mining, operationId!, SENT.txHash)
          return Promise.reject(new Error("socket closed"))
        })
      const held = account({
        node: pending as never,
        included: () => new Promise(() => {}),
        send: (_, operationId) => lost(operationId),
        createPaylink: (_, operationId) => lost(operationId),
      })
      const page = (open = running(holding(held)))
      await page.settled()
      await page.request("signIn", SIGN_IN)
      expect(await page.request(method, params)).toMatchObject(reply)
      expect(held.operations.running.get()).toMatchObject([{ state: "sent", txHash: SENT.txHash }])
      expect(await page.request("send", PAYMENT)).toEqual(IN_FLIGHT)
    },
  )

  it("holds payments through an early dropped receipt, and fails the payment once its wait ends", async () => {
    vi.useFakeTimers()
    let include!: () => void
    const included = new Promise<void>((resolve) => (include = resolve))
    const dropped = { getTxReceipt: () => Promise.resolve({ status: TxStatus.DROPPED }) }
    const held = account({ node: dropped as never, included: () => included })
    const page = (open = running(holding(held)))
    await vi.advanceTimersByTimeAsync(0)
    await page.request("signIn", SIGN_IN)
    await vi.advanceTimersByTimeAsync(0)
    expect(await page.request("send", PAYMENT)).toEqual({ ok: true, value: SENT })
    // A node can call a transaction dropped in the moment after it took it.
    await vi.advanceTimersByTimeAsync(10_000)
    expect(held.operations.running.get()).toMatchObject([{ state: "sent" }])
    expect(await page.request("send", PAYMENT)).toEqual(IN_FLIGHT)
    // The wait ends with the node still calling it dropped.
    include()
    await vi.advanceTimersByTimeAsync(0)
    expect(held.operations.view.get().records).toMatchObject([
      { state: "failed", cause: "dropped" },
    ])
    expect(await page.request("send", PAYMENT)).toEqual({ ok: true, value: SENT })
  })

  it("takes the next payment after one the page refused", async () => {
    const sends = [() => Promise.reject(new WalletError("tx.failed")), () => Promise.resolve(SENT)]
    const page = (open = running(holding(account({ send: () => sends.shift()!() }))))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    expect(await page.request("send", PAYMENT)).toEqual({
      ok: false,
      failure: { code: "tx.failed" },
    })
    // The refused payment gave its background time back.
    expect(page.holds).toEqual([true, false])
    expect(page.states.at(-1)?.busy).toBeUndefined()
    expect(await page.request("send", PAYMENT)).toEqual({ ok: true, value: SENT })
  })

  it("reads the balance again once a payment's transaction is in a block, ahead of its poll", async () => {
    vi.useFakeTimers()
    let include!: () => void
    const included = new Promise<void>((resolve) => (include = resolve))
    const figures = [ATOMIC, 7n]
    const held = account({
      included: () => included,
      balance: () =>
        Promise.resolve({ atomic: figures.shift() ?? 7n, symbol: "DAI", decimals: 18 }),
    })
    const page = (open = running(holding(held)))
    await vi.advanceTimersByTimeAsync(0)
    await page.request("signIn", SIGN_IN)
    await vi.advanceTimersByTimeAsync(0)
    await page.request("send", PAYMENT)
    await vi.advanceTimersByTimeAsync(0)
    expect(page.balance()?.atomic).toBe(ATOMIC.toString())
    include()
    await vi.advanceTimersByTimeAsync(0)
    expect(page.balance()?.atomic).toBe("7")
  })

  it("lists the transfer a payment made once it is in a block, ahead of the scan's cadence", async () => {
    vi.useFakeTimers()
    let include!: () => void
    const included = new Promise<void>((resolve) => (include = resolve))
    const list = memoryStore<EngineActivity>({ items: [], complete: false })
    const sent: ActivityItem = {
      id: SENT.txHash,
      ts: 1,
      direction: "out",
      pending: false,
      kind: "transfer",
      state: "success",
      counterparty: { tag: "bob" },
    }
    let chain: ActivityItem[] = []
    const held = account({
      included: () => included,
      activity: activity(list.readonly, () => list.set({ items: chain, complete: true })),
    })
    const page = (open = running(holding(held)))
    await vi.advanceTimersByTimeAsync(0)
    await page.request("signIn", SIGN_IN)
    await vi.advanceTimersByTimeAsync(0)
    expect(page.states.at(-1)?.account?.activity).toEqual({ items: [], complete: true })
    await page.request("send", PAYMENT)
    chain = [sent]
    include()
    await vi.advanceTimersByTimeAsync(0)
    expect(page.states.at(-1)?.account?.activity).toEqual({ items: [sent], complete: true })
  })
})

describe("engine lifecycle", () => {
  it("pauses the balance's poll while the app is in the background, and reads it once on return", async () => {
    vi.useFakeTimers()
    let reads = 0n
    const held = account({
      balance: () => Promise.resolve({ atomic: ++reads, symbol: "DAI", decimals: 18 }),
    })
    const page = (open = running(holding(held)))
    await vi.advanceTimersByTimeAsync(0)
    await page.request("signIn", SIGN_IN)
    await vi.advanceTimersByTimeAsync(0)
    page.hear("background")
    const hidden = BigInt(page.balance()!.atomic)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(page.balance()?.atomic).toBe(hidden.toString())
    page.hear("foreground")
    await vi.advanceTimersByTimeAsync(1_000)
    expect(page.balance()?.atomic).toBe((hidden + 1n).toString())
  })

  it.each([
    { method: "send", params: '{"amount":"5","tag":"bob"}', value: SENT },
    { method: "createPaylink", params: '{"amount":"5"}', value: PAYLINK },
  ] as const)(
    "has the app hold background time while $method proves, until the node has it",
    async ({ method, params, value }) => {
      let take!: () => void
      const taken = new Promise<void>((resolve) => (take = resolve))
      const page = (open = running(
        holding(
          account({
            [method]: () => taken.then(() => value),
          }),
        ),
      ))
      await page.settled()
      await page.request("signIn", SIGN_IN)
      const reply = page.request(method, params)
      await vi.waitFor(() => expect(page.states.at(-1)?.busy).toEqual({ work: [method] }))
      expect(page.holds).toEqual([true])
      take()
      expect(await reply).toEqual({ ok: true, value })
      expect(page.states.at(-1)?.busy).toBeUndefined()
      expect(page.holds).toEqual([true, false])
    },
  )

  it("keeps a payment's operation running while the app is away, inside the background time it holds", async () => {
    const IN_FLIGHT = { ok: false, failure: { code: "operation.running" } }
    let take!: () => void
    const taken = new Promise<void>((resolve) => (take = resolve))
    // The node has the payment once `take` runs. No block has it before the test ends.
    const held = account({
      send: () => taken.then(() => SENT),
      included: () => new Promise(() => {}),
    })
    const page = (open = running(holding(held)))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    const reply = page.request("send", '{"amount":"5","tag":"bob"}')
    await vi.waitFor(() =>
      expect(held.operations.running.get()).toMatchObject([{ flow: "send", state: "local" }]),
    )
    // The app holds its background time while the operation runs.
    expect(page.holds).toEqual([true])
    page.hear("background")
    page.hear("expired")
    expect(page.states.at(-1)?.busy).toEqual({ work: ["send"], interrupted: true })
    expect(await page.request("createPaylink", '{"amount":"5"}')).toEqual(IN_FLIGHT)
    page.hear("foreground")
    take()
    expect(await reply).toEqual({ ok: true, value: SENT })
    expect(held.operations.running.get()).toMatchObject([
      { flow: "send", state: "sent", txHash: SENT.txHash },
    ])
    expect(page.holds).toEqual([true, false])
    expect(page.states.at(-1)?.busy).toBeUndefined()
  })
})

describe("engine requests", () => {
  const ready = () => Promise.resolve(booted())
  const unknown = { ok: false, failure: { code: "invariant", detail: expect.any(String) } }

  it.each([
    { method: "blockNumber", params: "null", boot: ready, reply: { ok: true, value: BLOCK } },
    {
      method: "blockNumber",
      params: "null",
      boot: () => Promise.reject(new WalletError("wallet.notReady")),
      reply: { ok: false, failure: { code: "wallet.notReady" } },
    },
    { method: "constructor", params: "null", boot: ready, reply: unknown },
    { method: "blockNumber", params: "{", boot: ready, reply: unknown },
  ])("$method($params) replies $reply.ok over the page's entry", async (request) => {
    const page = (open = running(request.boot))
    await page.settled()
    expect(await page.request(request.method, request.params)).toEqual(request.reply)
  })
})

describe("engine passkey creation", () => {
  const recording = (userHandle: string) =>
    JSON.stringify({ userHandle, created: registration(), read })
  const ADA = bytesToHex(encodeUserHandle("ada"))
  const refused = { ok: false, failure: { code: "invariant", detail: expect.any(String) } }

  it.each([
    {
      name: "holds a recorded creation for the account that follows",
      method: "createPasskeyFromRecord",
      params: recording(ADA),
      reply: { ok: true, value: null },
    },
    {
      name: "refuses a recording whose passkey carries no name",
      method: "createPasskeyFromRecord",
      params: recording("00"),
      reply: refused,
    },
    {
      name: "refuses a creation with no app to ask",
      method: "createPasskey",
      params: JSON.stringify({ name: "ada" }),
      reply: refused,
    },
  ])("$name", async ({ method, params, reply }) => {
    const page = (open = running(() => Promise.resolve(booted())))
    await page.settled()
    expect(await page.request(method, params)).toEqual(reply)
  })

  it("says a passkey was saved when the creation fails after iOS saved it", async () => {
    const page = (open = running(() => Promise.resolve(booted())))
    await page.settled()
    const noRead = JSON.stringify({ userHandle: ADA, created: registration() })
    expect(await page.request("createPasskeyFromRecord", noRead)).toEqual({
      ok: false,
      failure: { code: "invariant", detail: expect.any(String), passkeyWritten: true },
    })
  })

  it("refuses a passkey once an account has signed in, since the app signs with the new one", async () => {
    const page = (open = running(holding(account())))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    expect(await page.request("createPasskeyFromRecord", recording(ADA))).toEqual(refused)
  })
})
