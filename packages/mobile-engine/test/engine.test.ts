import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { createPace } from "@obsidion/core/cadence"
import { bestEffort, WalletError } from "@obsidion/core/errors"
import {
  matchWireNameHash,
  memoryBackend,
  memoryStore,
  openDatabase,
  queries,
  type OperationRecord,
  type QueryState,
  type ReadonlyStore,
} from "@obsidion/front-core/headless"
import { NoWalletForPasskeyError, bytesToHex, encodeUserHandle } from "@obsidion/passkey-web"
import { namehash } from "viem"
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
import { createPaymentStage } from "../src/app/paymentStage"
import { openPayments } from "../src/app/payments"
import { serve, type PageEntry } from "../src/app/serve"
import type { AccountActivity } from "../src/app/activity"
import type { BridgedSession } from "../src/app/bridged"
import type {
  ActivityItem,
  AppEvent,
  EngineActivity,
  EngineContacts,
  EnginePrefs,
  EngineState,
  OperationView,
  PasskeyAssertion,
  PaymentRun,
  RecordsView,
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

/** The Session's payments, each made at once unless `over` says otherwise. */
const bridged = (
  over: {
    send?: BridgedSession["payments"]["send"]["run"]
    createPaylink?: BridgedSession["payments"]["createPaylink"]["run"]
  } = {},
  operations = memoryStore<RecordsView<OperationView>>({
    records: [],
    loaded: true,
    failed: false,
  }),
): BridgedSession => ({
  stores: { operations: operations.readonly },
  payments: {
    send: { flow: "send", run: over.send ?? (() => Promise.resolve(SENT)) },
    createPaylink: {
      flow: "paylink-create",
      run: over.createPaylink ?? ((_params, link) => (link(PAYLINK.url), Promise.resolve(PAYLINK))),
    },
  },
  prepare: () => Promise.resolve(),
})

const account = (over: Partial<OpenedAccount> = {}): OpenedAccount => ({
  address: ADDRESS,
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
  createRequestLink: () => Promise.resolve(REQUEST_LINK),
  running: memoryStore<readonly OperationRecord[]>([]).readonly,
  feesTooHigh: memoryStore<QueryState<boolean>>({ status: "pending", refreshing: false }).readonly,
  bridged: bridged(),
  close: () => {},
  ...over,
})

const found = (held = account(), stale = false): FoundAccount => ({
  stale,
  tag: "ada",
  name: () => undefined,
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
const posted = { protocol: 4, ...facts, prefs: { hideBalances: false } } as const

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
  saved: EnginePrefs = { hideBalances: false },
  /** The phone's storage refuses every write. */
  unwritable = false,
) {
  /** Each time the page kept the phone's settings, what it kept. */
  const written: EnginePrefs[] = []
  const pace = createPace()
  /** Each time the page told the app its work began, true, and that the last of it ended. */
  const holds: boolean[] = []
  const lifecycle = createLifecycle(pace, (held) => holds.push(held))
  const { visible } = lifecycle
  const now = Date.now
  const payment = createPaymentStage(now)
  let reloads = 0
  /** Each batch of Store values the page posted to the app. */
  const stored: unknown[] = []
  const engine = createEngine({
    ...facts,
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
    postStores: (values) => stored.push(JSON.parse(values)),
    ...BROWSER,
    prefs: {
      read: () => saved,
      write: (prefs) => {
        if (unwritable) throw new Error("storage full")
        written.push(prefs)
      },
    },
    payment,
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
    states,
    stop,
    settled,
    request,
    balance,
    hear,
    holds,
    reloads: () => reloads,
    written,
    payment,
    stored,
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

  it("says when a failed boot could not reach the network", async () => {
    vi.useFakeTimers()
    const offline = new TypeError("Load failed")
    const boots = [
      () => Promise.reject(offline),
      () => Promise.reject(new WalletError("config.invalid")),
    ]
    const page = (open = running(() => boots.shift()!()))
    await vi.advanceTimersByTimeAsync(0)
    expect(page.states.at(-1)?.failure).toEqual({
      code: "unknown",
      detail: offline.message,
      unreachable: true,
    })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(page.states.at(-1)?.failure).toEqual({ code: "config.invalid" })
  })

  it("tells the app the phone's settings, and keeps those the app changes", async () => {
    const page = (open = running(() => Promise.resolve(booted()), undefined, {
      hideBalances: true,
    }))
    await page.settled()
    expect(page.states.at(-1)?.prefs).toEqual({ hideBalances: true })
    expect(await page.request("savePrefs", JSON.stringify({ hideBalances: false }))).toEqual({
      ok: true,
      value: null,
    })
    expect(page.states.at(-1)?.prefs).toEqual({ hideBalances: false })
    expect(page.written).toEqual([{ hideBalances: false }])
  })

  it("keeps the settings the app changes while the phone cannot store them", async () => {
    const page = (open = running(() => Promise.resolve(booted()), undefined, undefined, true))
    await page.settled()
    expect(await page.request("savePrefs", JSON.stringify({ hideBalances: true }))).toEqual({
      ok: true,
      value: null,
    })
    expect(page.states.at(-1)?.prefs).toEqual({ hideBalances: true })
    expect(page.written).toEqual([])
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
      openedAt: Date.now(),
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

  /** Each step a sign-in posted, once per step. */
  const stepsOf = (states: EngineState[]) =>
    states
      .flatMap((state) => (state.signIn ? [state.signIn.step] : []))
      .filter((step, i, steps) => step !== steps[i - 1])

  it("says while network fees are above what the ClaimFPC pays", async () => {
    const fees = memoryStore<QueryState<boolean>>({ status: "pending", refreshing: true })
    const page = (open = running(holding(account({ feesTooHigh: fees.readonly }))))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    const said = () => page.states.at(-1)?.account?.feesTooHigh
    await vi.waitFor(() => expect(page.states.at(-1)?.account?.address).toBe(ADDRESS))
    expect(said()).toBeUndefined()
    fees.set({ status: "ready", value: true, refreshing: false })
    await vi.waitFor(() => expect(said()).toBe(true))
    fees.set({ status: "ready", value: false, refreshing: false })
    await vi.waitFor(() => expect(said()).toBeUndefined())
  })

  it("posts where a sign-in asked during the boot stands, until its account opens", async () => {
    vi.useFakeTimers()
    let boot!: (wallet: BootedWallet) => void
    let opens!: (held: OpenedAccount) => void
    const page = (open = running(() => new Promise((resolve) => (boot = resolve))))
    const reply = page.request("signIn", SIGN_IN)
    await vi.advanceTimersByTimeAsync(0)
    expect(page.states.at(-1)).toMatchObject({
      wallet: "loading",
      signIn: { step: "waiting", since: Date.now() },
    })
    await vi.advanceTimersByTimeAsync(5_000)
    const finding = Date.now()
    boot(
      booted({
        find: () =>
          Promise.resolve({
            stale: false,
            tag: "ada",
            name: () => undefined,
            open: () => new Promise((resolve) => (opens = resolve)),
          }),
      }),
    )
    await vi.advanceTimersByTimeAsync(0)
    expect(page.states.at(-1)).toMatchObject({ signIn: { step: "opening", since: finding } })
    await vi.advanceTimersByTimeAsync(3_000)
    opens(account({ tag: "ada" }))
    expect(await reply).toEqual({ ok: true, value: { address: ADDRESS, tag: "ada" } })
    expect(stepsOf(page.states)).toEqual(["waiting", "finding", "opening"])
    expect(page.states.at(-1)).not.toHaveProperty("signIn")
    expect(page.states.at(-1)?.account).toMatchObject({ tag: "ada", openedAt: finding + 3_000 })
  })

  it("posts the clearing of another account's data, and no step once a sign-in fails", async () => {
    const page = (open = running(staleThenFresh()))
    await page.settled()
    expect(await page.request("signIn", SIGN_IN)).toEqual(fresh)
    expect(stepsOf(page.states)).toEqual(["finding", "clearing", "opening"])
    page.stop()
    page.engine.close()

    const refused = (open = running(() =>
      Promise.resolve(booted({ find: () => Promise.reject(new NoWalletForPasskeyError()) })),
    ))
    await refused.settled()
    expect(await refused.request("signIn", SIGN_IN)).toMatchObject({ ok: false })
    expect(stepsOf(refused.states)).toEqual(["finding"])
    expect(refused.states.at(-1)).not.toHaveProperty("signIn")
  })

  it("says when a sign-in could not reach the network", async () => {
    const timedOut = new WalletError("timeout", "getNodeInfo timed out after 30000ms")
    const page = (open = running(() =>
      Promise.resolve(booted({ find: () => Promise.reject(timedOut) })),
    ))
    await page.settled()
    expect(await page.request("signIn", SIGN_IN)).toEqual({
      ok: false,
      failure: { code: "timeout", detail: expect.any(String), unreachable: true },
    })
  })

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

describe("engine sign-in with a passkey that carries no tag", () => {
  const TAG = "anothertest"
  const TOKEN = `0x${"0c".repeat(32)}`

  /**
   * An account made on v5 and moved to v6, as @anothertest's: the registry names it by its tag's
   * hash, and its passkey, made before the web wrote names into handles, carries none.
   */
  const migrated = (open: FoundAccount["open"]): FoundAccount => ({
    stale: false,
    name: (typed) => matchWireNameHash(typed, "zk.test", namehash(`${TAG}.zk.test`)) ?? undefined,
    open,
  })

  /** What the account pays with under `tag`, over a token that exists only here. */
  const payingAs = (tag: string) =>
    openPayments({
      account: { getAddress: () => AztecAddress.fromStringUnsafe(ADDRESS) },
      token: {
        fetchTokenInformation: () =>
          Promise.resolve({ address: TOKEN, name: "Dai", symbol: "DAI", decimals: 18 }),
      },
      resolveTag: () => Promise.resolve({ status: "notFound" }),
      tag,
      networkId: ROLLUP,
      linkOrigin: "https://wallet.test",
      now: Date.now,
    })

  const action = (params: object) => JSON.stringify(params)
  const needsTag = (page: ReturnType<typeof running>) =>
    vi.waitFor(() => expect(page.states.at(-1)?.signIn?.step).toBe("needsTag"))

  it("opens a v5-migrated account under the tag the person types, which Receive and a link carry", async () => {
    const opened: string[] = []
    const find = () =>
      Promise.resolve(
        migrated(async (tag) => {
          opened.push(tag)
          return account({ tag, ...payingAs(tag) })
        }),
      )
    const page = (open = running(() => Promise.resolve(booted({ find }))))
    await page.settled()
    const reply = page.request("signIn", SIGN_IN)
    await needsTag(page)
    expect(opened).toEqual([])

    expect(
      await page.request("signInAction", action({ action: "confirmTag", tag: "ada" })),
    ).toEqual({
      ok: true,
      value: null,
    })
    expect(page.states.at(-1)?.signIn).toMatchObject({ step: "needsTag", wrongTag: "ada" })
    expect(opened).toEqual([])

    await page.request("signInAction", action({ action: "confirmTag", tag: " @AnotherTest " }))
    expect(await reply).toEqual({ ok: true, value: { address: ADDRESS, tag: TAG } })
    expect(opened).toEqual([TAG])
    expect(page.states.at(-1)).not.toHaveProperty("signIn")

    // Receive shows the tag, and its request link asks for it.
    expect(page.states.at(-1)?.account?.tag).toBe(TAG)
    expect(await page.request("createRequestLink", action({ amount: "1" }))).toMatchObject({
      ok: true,
      value: { url: expect.stringContaining(`/pay/${TAG}#`) },
    })
  })

  it("asks for the tag before it deletes another account's data, so a cancel there deletes nothing", async () => {
    let stale = true
    const removed: true[] = []
    const removeData = async () => {
      removed.push(true)
      stale = false
    }
    const find = () => Promise.resolve({ ...migrated(async (tag) => account({ tag })), stale })
    const page = (open = running(() => Promise.resolve(booted({ find })), removeData))
    await page.settled()
    const cancelled = page.request("signIn", SIGN_IN)
    await needsTag(page)
    await page.request("signInAction", action({ action: "cancel" }))
    expect(await cancelled).toMatchObject({ ok: false, failure: { code: "aborted" } })
    expect(removed).toEqual([])
    expect(page.states.at(-1)).not.toHaveProperty("signIn")

    const again = page.request("signIn", SIGN_IN)
    await needsTag(page)
    await page.request("signInAction", action({ action: "confirmTag", tag: TAG }))
    expect(await again).toEqual({ ok: true, value: { address: ADDRESS, tag: TAG } })
    expect(removed).toEqual([true])
  })

  it("refuses an answer when no sign-in waits for a tag, and asks none of a passkey that carries one", async () => {
    const page = (open = running(() => Promise.resolve(booted())))
    await page.settled()
    expect(
      await page.request("signInAction", action({ action: "confirmTag", tag: TAG })),
    ).toMatchObject({
      ok: false,
      failure: { code: "invariant" },
    })
    expect(await page.request("signIn", SIGN_IN)).toMatchObject({ ok: true })
    expect(page.states.flatMap((state) => state.signIn?.step ?? [])).not.toContain("needsTag")
  })
})

describe("engine payments", () => {
  const PAYMENT = JSON.stringify({ amount: "5", tag: "bob" })
  const IN_FLIGHT = { ok: false, failure: { code: "operation.running" } }
  type Page = ReturnType<typeof running>
  const run = (page: Page) => page.payment.run.get()
  /** A step the test lets the fake flow pass. */
  const gate = () => {
    let pass!: () => void
    return { passed: new Promise<void>((resolve) => (pass = resolve)), pass: () => pass() }
  }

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

  it("serves the payment's steps as a Store, beside the Session's Operations", async () => {
    let page!: Page
    const [signed, proved, taken] = [gate(), gate(), gate()]
    // The account's signer and the app's prover, as the page wires them.
    const held = account({
      bridged: bridged({
        send: async () => {
          page.payment.hear({ kind: "asked" })
          await signed.passed
          page.payment.hear({ kind: "signed" })
          await proved.passed
          page.payment.hear({ kind: "proved" })
          await taken.passed
          return SENT
        },
      }),
    })
    page = open = running(holding(held))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    await page.request("storeSubscribe", JSON.stringify({ id: "p", store: "paymentRun" }))
    await page.request("storeSubscribe", JSON.stringify({ id: "o", store: "operations" }))
    const reply = page.request("send", PAYMENT)
    for (const [step, gate] of [
      ["passkey", signed],
      ["proving", proved],
      ["sending", taken],
    ] as const) {
      await vi.waitFor(() => expect(run(page)?.step).toBe(step))
      gate.pass()
    }
    expect(await reply).toEqual({ ok: true, value: SENT })
    const about = { kind: "send", flow: "send", amount: "5", tag: "bob" }
    const runs = page.stored.flatMap((batch) =>
      "p" in (batch as object) ? [(batch as { p: PaymentRun | null }).p] : [],
    )
    expect(runs.map((r) => r && { ...about, step: r.step })).toEqual([
      null,
      { ...about, step: "preparing" },
      { ...about, step: "passkey" },
      { ...about, step: "proving" },
      { ...about, step: "sending" },
    ])
    expect(page.stored[1]).toEqual({ o: { records: [], loaded: true, failed: false } })
  })

  it("takes the next payment after a request whose params it could not read", async () => {
    const page = (open = running(holding(account())))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    expect(await page.request("send", "null")).toMatchObject({ ok: false })
    expect(await page.request("send", PAYMENT)).toEqual({ ok: true, value: SENT })
  })

  it("names a send's payee in its registered form, however the request typed it", async () => {
    const page = (open = running(holding(account())))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    await page.request("send", JSON.stringify({ amount: "5", tag: " @Bob " }))
    expect(run(page)?.tag).toBe("bob")
  })

  it("carries a paylink's address as soon as its flow names it", async () => {
    const page = (open = running(holding(account())))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    await page.request("createPaylink", '{"amount":"5"}')
    expect(run(page)).toMatchObject({
      kind: "createPaylink",
      flow: "paylink-create",
      url: PAYLINK.url,
    })
  })

  it("refuses a second payment while one runs, or while an earlier page's Operation runs", async () => {
    const first = gate()
    const sends = [() => first.passed.then(() => SENT), () => Promise.resolve(SENT)]
    const earlier = memoryStore<readonly OperationRecord[]>([])
    const page = (open = running(
      holding(
        account({ running: earlier.readonly, bridged: bridged({ send: () => sends.shift()!() }) }),
      ),
    ))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    const reply = page.request("send", PAYMENT)
    await vi.waitFor(() => expect(run(page)?.step).toBe("preparing"))
    const before = run(page)
    expect(await page.request("createPaylink", '{"amount":"9"}')).toEqual(IN_FLIGHT)
    expect(run(page)).toEqual(before)
    first.pass()
    await reply
    earlier.set([{ operationId: "send-1", state: "sent" } as OperationRecord])
    expect(await page.request("send", PAYMENT)).toEqual(IN_FLIGHT)
    earlier.set([])
    expect(await page.request("send", PAYMENT)).toEqual({ ok: true, value: SENT })
  })

  it("holds background time until the payment's Operation has its transaction", async () => {
    const operations = memoryStore<RecordsView<OperationView>>({
      records: [],
      loaded: true,
      failed: false,
    })
    const page = (open = running(
      holding(account({ bridged: bridged({ send: () => new Promise(() => {}) }, operations) })),
    ))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    void page.request("send", PAYMENT)
    await vi.waitFor(() => expect(page.holds).toEqual([true]))
    const op = (flow: string, state: OperationView["state"], startedAt: number): OperationView => ({
      operationId: `${flow}-${startedAt}`,
      flow,
      state,
      startedAt,
    })
    const begun = run(page)!.startedAt
    // Another flow's, an earlier one's, and this one's before its transaction leave the hold on.
    operations.set({
      records: [
        op("paylink-create", "sent", begun),
        op("send", "sent", begun - 1),
        op("send", "local", begun),
      ],
      loaded: true,
      failed: false,
    })
    await new Promise((resolve) => setTimeout(resolve))
    expect(page.holds).toEqual([true])
    operations.set({ records: [op("send", "sent", begun)], loaded: true, failed: false })
    await vi.waitFor(() => expect(page.holds).toEqual([true, false]))
  })

  it.each([
    { name: "before the passkey", signs: false, code: "contact.unregistered", step: "preparing" },
    { name: "while it proves", signs: true, code: "tx.failed", step: "proving" },
  ] as const)("keeps a payment that failed $name, then takes the next", async (c) => {
    let page!: Page
    const sends = [
      async () => {
        if (c.signs) {
          page.payment.hear({ kind: "asked" })
          page.payment.hear({ kind: "signed" })
        }
        throw new WalletError(c.code)
      },
      () => Promise.resolve(SENT),
    ]
    page = open = running(holding(account({ bridged: bridged({ send: () => sends.shift()!() }) })))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    expect(await page.request("send", PAYMENT)).toEqual({ ok: false, failure: { code: c.code } })
    expect(run(page)).toMatchObject({ step: c.step, failure: { code: c.code } })
    // The refused payment gave its background time back.
    expect(page.holds).toEqual([true, false])
    expect(await page.request("send", PAYMENT)).toEqual({ ok: true, value: SENT })
    expect(run(page)?.failure).toBeUndefined()
  })

  it("leaves no payment once the passkey sheet closes", async () => {
    let page!: Page
    const send = async () => {
      page.payment.hear({ kind: "asked" })
      throw new WalletError("aborted", "the passkey sheet was closed")
    }
    page = open = running(holding(account({ bridged: bridged({ send }) })))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    expect(await page.request("send", PAYMENT)).toMatchObject({
      ok: false,
      failure: { code: "aborted" },
    })
    expect(run(page)).toBeUndefined()
  })

  it("runs no flow once the payment's preparation refuses it, as while network fees are high", async () => {
    const send = vi.fn(() => Promise.resolve(SENT))
    const refused = new WalletError("sponsorship.feesTooHigh", "network fees are above the cap")
    const prepare = () => Promise.reject(refused)
    const page = (open = running(holding(account({ bridged: { ...bridged({ send }), prepare } }))))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    expect(await page.request("send", PAYMENT)).toMatchObject({
      ok: false,
      failure: { code: "sponsorship.feesTooHigh" },
    })
    expect(send).not.toHaveBeenCalled()
    expect(run(page)).toMatchObject({
      step: "preparing",
      failure: { code: "sponsorship.feesTooHigh" },
    })
  })

  it("reads the balance and the activity again once an Operation ends, ahead of their cadence", async () => {
    vi.useFakeTimers()
    const figures = [ATOMIC, 7n]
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
    const ops = memoryStore<readonly OperationRecord[]>([
      { operationId: "send-1", state: "sent" } as OperationRecord,
    ])
    const held = account({
      running: ops.readonly,
      balance: () =>
        Promise.resolve({ atomic: figures.shift() ?? 7n, symbol: "DAI", decimals: 18 }),
      activity: activity(list.readonly, () => list.set({ items: chain, complete: true })),
    })
    const page = (open = running(holding(held)))
    await vi.advanceTimersByTimeAsync(0)
    await page.request("signIn", SIGN_IN)
    await vi.advanceTimersByTimeAsync(0)
    expect(page.balance()?.atomic).toBe(ATOMIC.toString())
    expect(page.states.at(-1)?.account?.activity).toEqual({ items: [], complete: true })
    chain = [sent]
    ops.set([])
    await vi.advanceTimersByTimeAsync(0)
    expect(page.balance()?.atomic).toBe("7")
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
        holding(account({ bridged: bridged({ [method]: () => taken.then(() => value) }) })),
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
