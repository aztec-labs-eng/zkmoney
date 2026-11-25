import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { Gas, GasFees } from "@aztec-labs/stdlib/gas"
import type { AztecNode } from "@aztec-labs/stdlib/interfaces/client"
import { createPace } from "@obsidion/core/cadence"
import { Network } from "@obsidion/core/constants"
import { bestEffort, WalletError } from "@obsidion/core/errors"
import {
  matchWireNameHash,
  memoryBackend,
  memoryStore,
  openDatabase,
  queries,
  type ReadonlyStore,
} from "@obsidion/front-core/headless"
import { NoWalletForPasskeyError, bytesToHex, encodeUserHandle } from "@obsidion/passkey-web"
import { DEFAULT_CONTRACTS } from "@obsidion/sdk"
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
import { createPaymentStage, type Ending, type Inclusion } from "../src/app/paymentStage"
import { openPayments, type PaymentsDeps } from "../src/app/payments"
import { serve, type PageEntry } from "../src/app/serve"
import type { AccountActivity } from "../src/app/activity"
import type {
  ActivityItem,
  AppEvent,
  EngineActivity,
  EngineContacts,
  EnginePrefs,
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
const MINED = Promise.resolve<Inclusion>("mined")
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
  send: () => Promise.resolve({ ...SENT, included: MINED }),
  createPaylink: () => Promise.resolve({ ...PAYLINK, included: MINED }),
  createRequestLink: () => Promise.resolve(REQUEST_LINK),
  watch: () => new Promise(() => {}),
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
const posted = { protocol: 3, ...facts, prefs: { hideBalances: false } } as const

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
  const BOB = `0x${"2b".repeat(32)}`
  const TX = `0x${"0e".repeat(32)}`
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

  /** What the account pays with under `tag`, over a node and a token that exist only here. */
  type Paylinks = Awaited<ReturnType<PaymentsDeps["paylinks"]>>
  const payingAs = (tag: string, createPaylinkContract: Paylinks["createPaylinkContract"]) =>
    openPayments({
      node: {
        getNodeInfo: () => Promise.resolve({ txsLimits: { gas: new Gas(1_000, 2_000) } }),
        getCurrentMinFees: () => Promise.resolve(new GasFees(1, 1)),
        getBlockData: () =>
          Promise.resolve({
            header: { globalVariables: { gasFees: new GasFees(3, 3), timestamp: 1n } },
          }),
        getTxReceipt: () =>
          Promise.resolve({
            isMined: () => true,
            isDropped: () => false,
            hasExecutionReverted: () => false,
          }),
      } as unknown as AztecNode,
      account: {
        getAddress: () => AztecAddress.fromStringUnsafe(ADDRESS),
        makeSpendMetadataResolver: () => Promise.resolve(() => Promise.resolve([])),
      } as unknown as PaymentsDeps["account"],
      token: {
        tokenAddress: AztecAddress.fromStringUnsafe(TOKEN),
        fetchTokenInformation: () =>
          Promise.resolve({ address: TOKEN, name: "Dai", symbol: "DAI", decimals: 18 }),
      },
      session: {} as PaymentsDeps["session"],
      prepare: () => Promise.resolve(),
      sponsor: () => Promise.resolve(AztecAddress.fromStringUnsafe(`0x${"0d".repeat(32)}`)),
      paylinks: () =>
        Promise.resolve({
          computeCommitmentHash: () => Promise.resolve(Fr.ZERO),
          createPaylinkContract,
        }),
      resolveTag: () =>
        Promise.resolve({
          status: "resolved",
          account: `0x${"5e".repeat(20)}`,
          l2Address: BOB,
          rollupId: "7",
          sipaStealthPublicKey: { x: 1n, y: 2n },
          xmtpAddress: `0x${"6f".repeat(20)}`,
        }),
      pace: { wait: () => Promise.resolve() },
      msk: new Fr(99n),
      tag,
      network: Network.SANDBOX,
      networkId: ROLLUP,
      linkOrigin: "https://wallet.test",
      now: Date.now,
    })

  const action = (params: object) => JSON.stringify(params)
  const needsTag = (page: ReturnType<typeof running>) =>
    vi.waitFor(() => expect(page.states.at(-1)?.signIn?.step).toBe("needsTag"))

  it("opens a v5-migrated account under the tag the person types, which Receive and a link carry", async () => {
    const createPaylinkContract = vi.fn<Paylinks["createPaylinkContract"]>(() =>
      Promise.resolve({
        secret: new Fr(11n),
        paylinkType: DEFAULT_CONTRACTS.paylinkDirect,
        fallbackKeyHash: new Fr(12n),
        classId: new Fr(13n),
        chainId: 31_337,
        rollupVersion: 7,
        fallbackSecret: new Fr(14n),
        txHash: TX,
      }),
    )
    const opened: string[] = []
    const find = () =>
      Promise.resolve(
        migrated(async (tag) => {
          opened.push(tag)
          return account({ tag, ...payingAs(tag, createPaylinkContract) })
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
    // A link names its sender, so the payee sees @anothertest and not "Unknown sender".
    expect(await page.request("createPaylink", action({ amount: "1" }))).toMatchObject({
      ok: true,
    })
    expect(createPaylinkContract.mock.calls[0]?.[0]).toMatchObject({ senderTag: TAG })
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
    let include!: (inclusion: Inclusion) => void
    const included = new Promise<Inclusion>((resolve) => (include = resolve))
    const sends = [
      { ...SENT, included },
      { ...SENT, included: MINED },
    ]
    const page = (open = running(holding(account({ send: () => Promise.resolve(sends.shift()!) }))))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    // The node has the first payment, and no block does yet.
    expect(await page.request("send", PAYMENT)).toEqual({ ok: true, value: SENT })
    expect(await page.request("createPaylink", '{"amount":"5"}')).toEqual(IN_FLIGHT)
    expect(await page.request("send", PAYMENT)).toEqual(IN_FLIGHT)
    include("mined")
    await vi.waitFor(async () =>
      expect(await page.request("send", PAYMENT)).toEqual({ ok: true, value: SENT }),
    )
  })

  it("takes the next payment after one the page refused", async () => {
    const sends = [
      () => Promise.reject(new WalletError("tx.failed")),
      () => Promise.resolve({ ...SENT, included: MINED }),
    ]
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
    let include!: (inclusion: Inclusion) => void
    const included = new Promise<Inclusion>((resolve) => (include = resolve))
    const figures = [ATOMIC, 7n]
    const held = account({
      send: () => Promise.resolve({ ...SENT, included }),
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
    include("mined")
    await vi.advanceTimersByTimeAsync(0)
    expect(page.balance()?.atomic).toBe("7")
  })

  it("posts a payment's block only with the balance read after it", async () => {
    vi.useFakeTimers()
    let include!: (inclusion: Inclusion) => void
    const included = new Promise<Inclusion>((resolve) => (include = resolve))
    let reads = 0
    const held = account({
      send: () => Promise.resolve({ ...SENT, included }),
      // The read after the block takes a second to land.
      balance: () =>
        ++reads === 1
          ? Promise.resolve({ atomic: ATOMIC, symbol: "DAI", decimals: 18 })
          : new Promise((resolve) =>
              setTimeout(() => resolve({ atomic: 7n, symbol: "DAI", decimals: 18 }), 1_000),
            ),
    })
    const page = (open = running(holding(held)))
    await vi.advanceTimersByTimeAsync(0)
    await page.request("signIn", SIGN_IN)
    await vi.advanceTimersByTimeAsync(0)
    await page.request("send", PAYMENT)
    include("mined")
    await vi.advanceTimersByTimeAsync(2_000)
    const settled = page.states.filter((state) => state.account?.payment?.step === "settled")
    expect(settled).not.toEqual([])
    expect(settled.map((state) => state.account?.balance?.atomic)).not.toContain(ATOMIC.toString())
  })

  it("posts a payment's block when the balance after it cannot be read", async () => {
    vi.useFakeTimers()
    let include!: (inclusion: Inclusion) => void
    const included = new Promise<Inclusion>((resolve) => (include = resolve))
    let reads = 0
    const held = account({
      send: () => Promise.resolve({ ...SENT, included }),
      balance: () =>
        ++reads === 1
          ? Promise.resolve({ atomic: ATOMIC, symbol: "DAI", decimals: 18 })
          : new Promise(() => {}),
    })
    const page = (open = running(holding(held)))
    await vi.advanceTimersByTimeAsync(0)
    await page.request("signIn", SIGN_IN)
    await vi.advanceTimersByTimeAsync(0)
    await page.request("send", PAYMENT)
    include("mined")
    await vi.advanceTimersByTimeAsync(15_000)
    expect(page.states.at(-1)?.account?.payment?.step).toBe("settled")
  })

  it("lists the transfer a payment made once it is in a block, ahead of the scan's cadence", async () => {
    vi.useFakeTimers()
    let include!: (inclusion: Inclusion) => void
    const included = new Promise<Inclusion>((resolve) => (include = resolve))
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
      send: () => Promise.resolve({ ...SENT, included }),
      activity: activity(list.readonly, () => list.set({ items: chain, complete: true })),
    })
    const page = (open = running(holding(held)))
    await vi.advanceTimersByTimeAsync(0)
    await page.request("signIn", SIGN_IN)
    await vi.advanceTimersByTimeAsync(0)
    expect(page.states.at(-1)?.account?.activity).toEqual({ items: [], complete: true })
    await page.request("send", PAYMENT)
    chain = [sent]
    include("mined")
    await vi.advanceTimersByTimeAsync(0)
    expect(page.states.at(-1)?.account?.activity).toEqual({ items: [sent], complete: true })
  })
})

describe("engine payment stage", () => {
  const PAYMENT = JSON.stringify({ amount: "5", tag: "bob" })
  type Page = ReturnType<typeof running>
  /** A step the test lets the fake account pass. */
  const gate = () => {
    let pass!: () => void
    return { passed: new Promise<void>((resolve) => (pass = resolve)), pass: () => pass() }
  }
  const slice = (page: Page) => page.states.at(-1)?.account?.payment
  /** Each step the app heard, in order. */
  const steps = (page: Page) =>
    page.states
      .map((state) => state.account?.payment?.step)
      .filter((step, i, all) => step !== undefined && step !== all[i - 1])

  it("posts a send's steps, from the request to its block", async () => {
    let page!: Page
    const [signed, proved, taken] = [gate(), gate(), gate()]
    let include!: (inclusion: Inclusion) => void
    const included = new Promise<Inclusion>((resolve) => (include = resolve))
    // The account's signer and the app's prover, as the page wires them.
    const held = account({
      send: async () => {
        page.payment.hear({ kind: "asked" })
        await signed.passed
        page.payment.hear({ kind: "signed" })
        await proved.passed
        page.payment.hear({ kind: "proved" })
        await taken.passed
        return { ...SENT, included }
      },
    })
    page = open = running(holding(held))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    const reply = page.request("send", PAYMENT)
    const about = { kind: "send", amount: "5", tag: "bob", since: expect.any(Number) }
    await vi.waitFor(() => expect(slice(page)).toEqual({ ...about, step: "passkey" }))
    signed.pass()
    await vi.waitFor(() => expect(slice(page)).toEqual({ ...about, step: "proving" }))
    proved.pass()
    await vi.waitFor(() => expect(slice(page)).toEqual({ ...about, step: "sending" }))
    taken.pass()
    expect(await reply).toEqual({ ok: true, value: SENT })
    expect(slice(page)).toEqual({ ...about, step: "sent", txHash: SENT.txHash })
    include("mined")
    await vi.waitFor(() =>
      expect(slice(page)).toEqual({
        ...about,
        step: "settled",
        txHash: SENT.txHash,
        inBlock: true,
      }),
    )
    expect(steps(page)).toEqual(["preparing", "passkey", "proving", "sending", "sent", "settled"])
  })

  it("posts a paylink's steps, with no payee", async () => {
    const page = (open = running(holding(account())))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    expect(await page.request("createPaylink", '{"amount":"5"}')).toEqual({
      ok: true,
      value: PAYLINK,
    })
    await vi.waitFor(() =>
      expect(slice(page)).toEqual({
        kind: "createPaylink",
        amount: "5",
        step: "settled",
        since: expect.any(Number),
        txHash: PAYLINK.txHash,
        inBlock: true,
      }),
    )
  })

  it("names a send's payee in its registered form, however the request typed it", async () => {
    const page = (open = running(holding(account())))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    await page.request("send", JSON.stringify({ amount: "5", tag: " @Bob " }))
    expect(slice(page)?.tag).toBe("bob")
  })

  it.each([
    { name: "in a block", inclusion: "mined", ends: { step: "settled", inBlock: true } },
    {
      name: "dropped",
      inclusion: "dropped",
      ends: {
        step: "failed",
        during: "sent",
        failure: { code: "tx.failed", detail: expect.any(String) },
      },
    },
    // In a block, but it changed nothing: never Sent.
    {
      name: "reverted",
      inclusion: "reverted",
      ends: {
        step: "failed",
        during: "sent",
        failure: { code: "tx.failed", detail: expect.stringContaining("reverted") },
      },
    },
  ] as const)(
    "posts a transaction $name, and takes the next payment",
    async ({ inclusion, ends }) => {
      let include!: (inclusion: Inclusion) => void
      const sends = [
        { ...SENT, included: new Promise<Inclusion>((resolve) => (include = resolve)) },
        { ...SENT, included: MINED },
      ]
      const page = (open = running(
        holding(account({ send: () => Promise.resolve(sends.shift()!) })),
      ))
      await page.settled()
      await page.request("signIn", SIGN_IN)
      await page.request("send", PAYMENT)
      include(inclusion)
      await vi.waitFor(() =>
        expect(slice(page)).toEqual({
          kind: "send",
          amount: "5",
          tag: "bob",
          since: expect.any(Number),
          txHash: SENT.txHash,
          ...ends,
        }),
      )
      expect(await page.request("send", PAYMENT)).toEqual({ ok: true, value: SENT })
    },
  )

  /** A send the page gives up on after five minutes, whose watch `end` ends. */
  const givenUp = (over: Partial<OpenedAccount> = {}) => {
    let end!: (ending: Ending) => void
    const ended = new Promise<Ending>((resolve) => (end = resolve))
    const sends = [
      { ...SENT, included: Promise.resolve<Inclusion>("unknown") },
      { ...SENT, included: MINED },
    ]
    const held = account({
      send: () => Promise.resolve(sends.shift()!),
      watch: (txHash) => (txHash === SENT.txHash ? ended : new Promise(() => {})),
      ...over,
    })
    return { held, end }
  }
  const about = {
    kind: "send",
    amount: "5",
    tag: "bob",
    since: expect.any(Number),
    txHash: SENT.txHash,
  }

  it("refuses a second payment while it watches a transaction it gave up on", async () => {
    const { held, end } = givenUp()
    const page = (open = running(holding(held)))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    await page.request("send", PAYMENT)
    // Wallet hears that no block has it yet, and the page still takes no payment.
    await vi.waitFor(() =>
      expect(slice(page)).toEqual({ ...about, step: "settled", inBlock: false }),
    )
    expect(await page.request("send", PAYMENT)).toEqual({
      ok: false,
      failure: { code: "operation.running" },
    })
    end("mined")
    await vi.waitFor(async () =>
      expect(await page.request("send", PAYMENT)).toEqual({ ok: true, value: SENT }),
    )
  })

  it("posts a transaction it gave up on once it is in a block, with the balance after it", async () => {
    vi.useFakeTimers()
    let reads = 0
    const { held, end } = givenUp({
      // The read after the block takes a second to land.
      balance: () =>
        ++reads === 1
          ? Promise.resolve({ atomic: ATOMIC, symbol: "DAI", decimals: 18 })
          : new Promise((resolve) =>
              setTimeout(() => resolve({ atomic: 7n, symbol: "DAI", decimals: 18 }), 1_000),
            ),
    })
    const page = (open = running(holding(held)))
    await vi.advanceTimersByTimeAsync(0)
    await page.request("signIn", SIGN_IN)
    await vi.advanceTimersByTimeAsync(0)
    await page.request("send", PAYMENT)
    await vi.advanceTimersByTimeAsync(0)
    expect(slice(page)).toEqual({ ...about, step: "settled", inBlock: false })
    end("mined")
    await vi.advanceTimersByTimeAsync(2_000)
    expect(slice(page)).toEqual({ ...about, step: "settled", inBlock: true })
    const landed = page.states.filter((state) => {
      const payment = state.account?.payment
      return payment?.step === "settled" && payment.inBlock
    })
    expect(landed.map((state) => state.account?.balance?.atomic)).not.toContain(ATOMIC.toString())
  })

  it.each([
    { ending: "dropped", detail: "dropped" },
    { ending: "reverted", detail: "reverted" },
  ] as const)(
    "fails a transaction it gave up on once it is $ending, and then takes the next payment",
    async ({ ending, detail }) => {
      const { held, end } = givenUp()
      const page = (open = running(holding(held)))
      await page.settled()
      await page.request("signIn", SIGN_IN)
      await page.request("send", PAYMENT)
      await vi.waitFor(() => expect(slice(page)).toMatchObject({ step: "settled", inBlock: false }))
      end(ending)
      await vi.waitFor(() =>
        expect(slice(page)).toEqual({
          ...about,
          step: "failed",
          during: "sent",
          failure: { code: "tx.failed", detail: expect.stringContaining(detail) },
        }),
      )
      expect(await page.request("send", PAYMENT)).toEqual({ ok: true, value: SENT })
    },
  )

  it.each([
    { name: "before the passkey", signs: false, code: "contact.unregistered", during: "preparing" },
    { name: "while it proves", signs: true, code: "tx.failed", during: "proving" },
  ] as const)("posts a payment that failed $name, and the step it failed in", async (c) => {
    let page!: Page
    const held = account({
      send: async () => {
        if (c.signs) {
          page.payment.hear({ kind: "asked" })
          page.payment.hear({ kind: "signed" })
        }
        throw new WalletError(c.code)
      },
    })
    page = open = running(holding(held))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    expect(await page.request("send", PAYMENT)).toEqual({ ok: false, failure: { code: c.code } })
    expect(slice(page)).toEqual({
      kind: "send",
      amount: "5",
      tag: "bob",
      step: "failed",
      since: expect.any(Number),
      during: c.during,
      failure: { code: c.code },
    })
  })

  it("leaves no payment once the passkey sheet closes", async () => {
    let page!: Page
    const held = account({
      send: async () => {
        page.payment.hear({ kind: "asked" })
        throw new WalletError("aborted", "the passkey sheet was closed")
      },
    })
    page = open = running(holding(held))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    expect(await page.request("send", PAYMENT)).toMatchObject({
      ok: false,
      failure: { code: "aborted" },
    })
    expect(steps(page)).toEqual(["preparing", "passkey"])
    expect(slice(page)).toBeUndefined()
  })

  it("keeps the running payment when the page refuses a second one", async () => {
    const included = new Promise<Inclusion>(() => {})
    const page = (open = running(
      holding(account({ send: () => Promise.resolve({ ...SENT, included }) })),
    ))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    await page.request("send", PAYMENT)
    const sent = slice(page)
    expect(await page.request("send", JSON.stringify({ amount: "9", tag: "cy" }))).toMatchObject({
      ok: false,
      failure: { code: "operation.running" },
    })
    expect(slice(page)).toEqual(sent)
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
            [method]: () => taken.then(() => ({ ...value, included: MINED })),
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
