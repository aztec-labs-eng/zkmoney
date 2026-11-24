import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { Gas, GasFees } from "@aztec-labs/stdlib/gas"
import type { AztecNode } from "@aztec-labs/stdlib/interfaces/client"
import { TxExecutionResult, TxStatus } from "@aztec-labs/stdlib/tx"
import { createPace } from "@obsidion/core/cadence"
import { Network } from "@obsidion/core/constants"
import { bestEffort, WalletError } from "@obsidion/core/errors"
import { ProvingStage } from "@obsidion/core/types"
import {
  createContacts,
  createOperations,
  createWithdrawals,
  matchWireNameHash,
  memoryBackend,
  memoryStore,
  openDatabase,
  queries,
  type Database,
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
import { openPayments, type PaymentOperation, type PaymentsDeps } from "../src/app/payments"
import { heardTurns } from "../src/app/sendTurns"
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

const SENT = { txHash: `0x${"01".repeat(32)}` }
const PAYLINK = { txHash: `0x${"02".repeat(32)}`, url: "https://wallet.test/link#a" }

/** Receipts, as front-core's receipt pass reads them. */
const PENDING = { status: TxStatus.PENDING }
const MINED = {
  status: TxStatus.PROPOSED,
  executionResult: TxExecutionResult.SUCCESS,
  blockNumber: BLOCK,
}
const REVERTED = { ...MINED, executionResult: TxExecutionResult.REVERTED }
const DROPPED = { status: TxStatus.DROPPED }
type Receipt = typeof PENDING | typeof MINED | typeof DROPPED

/** A node whose receipt of a transaction is what `said` holds for it, else that a block has it. */
const node = (said = new Map<string, Receipt>()): BootedWallet["node"] => ({
  getTxReceipt: (hash) => Promise.resolve((said.get(hash.toString()) ?? MINED) as never),
})

/** A payment the node took, whose operation saved its hash first, as the sdk's hook does. */
const took =
  <T extends { txHash: string }>(made: T) =>
  async (_: unknown, op: PaymentOperation) => {
    await op.sent(made.txHash)
    return made
  }
const REQUEST_LINK = { url: "https://wallet.test/pay/ada#b" }

const NOTHING_YET: EngineActivity = { items: [], complete: true }
const NOBODY: EngineContacts = { all: [], recent: [], complete: true }

const activity = (
  list: ReadonlyStore<EngineActivity>,
  scan = () => {},
  links = () => {},
): AccountActivity => ({
  scan: () => Promise.resolve((scan(), true)),
  links: () => Promise.resolve((links(), true)),
  list,
  transactions: memoryStore({ records: [], loaded: true, failed: false }).readonly,
})

/** An account whose operations and withdrawals `db` keeps, as the page's wallet store does. */
const account = (
  over: Partial<OpenedAccount> = {},
  db: Database = openDatabase(memoryBackend()),
): OpenedAccount => ({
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
  send: took(SENT),
  createPaylink: took(PAYLINK),
  createRequestLink: () => Promise.resolve(REQUEST_LINK),
  operations: createOperations({ db, now: Date.now }),
  withdrawals: createWithdrawals({ db, now: Date.now }),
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
  node: node(),
  blockNumber: () => Promise.resolve(BLOCK),
  find: () => Promise.resolve(found()),
  stop: () => Promise.resolve(),
  ...over,
})

/** A wallet whose sign-in opens `held`, over a node whose receipts `said` holds. */
const holding = (held: OpenedAccount, said?: Map<string, Receipt>) => () =>
  Promise.resolve(booted({ node: node(said), find: () => Promise.resolve(found(held)) }))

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
  const prover = heardTurns(payment, now)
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
    pageProver: prover,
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
    prover,
    /** Runs the page's polls now, front-core's receipt pass among them. */
    poll: () => pace.wake(),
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
  const payingAs = (tag: string, sendToken: PaymentsDeps["token"]["sendToken"]) =>
    openPayments({
      node: {
        getNodeInfo: () => Promise.resolve({ txsLimits: { gas: new Gas(1_000, 2_000) } }),
        getCurrentMinFees: () => Promise.resolve(new GasFees(1, 1)),
        getBlockData: () =>
          Promise.resolve({ header: { globalVariables: { gasFees: new GasFees(3, 3) } } }),
      } as unknown as AztecNode,
      account: {
        getAddress: () => AztecAddress.fromStringUnsafe(ADDRESS),
        makeSpendMetadataResolver: () => Promise.resolve(() => Promise.resolve([])),
      } as unknown as PaymentsDeps["account"],
      token: {
        tokenAddress: AztecAddress.fromStringUnsafe(TOKEN),
        fetchTokenInformation: () =>
          Promise.resolve({ address: TOKEN, name: "Dai", symbol: "DAI", decimals: 18 }),
        sendToken,
      },
      prepare: () => Promise.resolve(),
      sponsor: () => Promise.resolve(AztecAddress.fromStringUnsafe(`0x${"0d".repeat(32)}`)),
      paylinks: () => Promise.reject(new Error("no paylinks here")),
      resolveTag: () =>
        Promise.resolve({
          status: "resolved",
          account: `0x${"5e".repeat(20)}`,
          l2Address: BOB,
          rollupId: "7",
          sipaStealthPublicKey: { x: 1n, y: 2n },
          xmtpAddress: `0x${"6f".repeat(20)}`,
        }),
      contacts: createContacts({ db: openDatabase(memoryBackend()), now: Date.now }),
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

  it("opens a v5-migrated account under the tag the person types, which Receive and a send carry", async () => {
    const sendToken = vi.fn<PaymentsDeps["token"]["sendToken"]>(() =>
      Promise.resolve({ txHash: Promise.resolve(TX), txPromise: Promise.resolve() } as never),
    )
    const opened: string[] = []
    const find = () =>
      Promise.resolve(
        migrated(async (tag) => {
          opened.push(tag)
          return account({ tag, ...payingAs(tag, sendToken) })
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
    // A send names its sender, so the payee sees @anothertest and not "Unknown sender".
    expect(await page.request("send", action({ amount: "1", tag: "bob" }))).toMatchObject({
      ok: true,
    })
    expect(sendToken.mock.calls[0]?.[2]).toMatchObject({ senderTag: TAG, recipientTag: "bob" })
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

  it("refuses a second payment until the receipt pass finds the first one's block", async () => {
    const said = new Map([[SENT.txHash, PENDING]])
    const page = (open = running(holding(account(), said)))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    // The node has the first payment, and no block does yet.
    expect(await page.request("send", PAYMENT)).toEqual({ ok: true, value: SENT })
    page.poll()
    expect(await page.request("createPaylink", '{"amount":"5"}')).toEqual(IN_FLIGHT)
    expect(await page.request("send", PAYMENT)).toEqual(IN_FLIGHT)
    said.set(SENT.txHash, MINED)
    page.poll()
    await vi.waitFor(async () =>
      expect(await page.request("send", PAYMENT)).toEqual({ ok: true, value: SENT }),
    )
  })

  it("takes the next payment after one the page refused", async () => {
    const sends = [() => Promise.reject(new WalletError("tx.failed")), took(SENT)]
    const page = (open = running(
      holding(account({ send: (payment, op) => sends.shift()!(payment, op) })),
    ))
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

  it("reads the balance again once the receipt pass finds a payment's block, ahead of its poll", async () => {
    vi.useFakeTimers()
    const said = new Map([[SENT.txHash, PENDING]])
    const figures = [ATOMIC, 7n]
    const held = account({
      balance: () =>
        Promise.resolve({ atomic: figures.shift() ?? 7n, symbol: "DAI", decimals: 18 }),
    })
    const page = (open = running(holding(held, said)))
    await vi.advanceTimersByTimeAsync(0)
    await page.request("signIn", SIGN_IN)
    await vi.advanceTimersByTimeAsync(0)
    await page.request("send", PAYMENT)
    await vi.advanceTimersByTimeAsync(0)
    expect(page.balance()?.atomic).toBe(ATOMIC.toString())
    said.set(SENT.txHash, MINED)
    // The receipt pass comes every 10 s, the balance's poll every 15 s.
    await vi.advanceTimersByTimeAsync(10_000)
    expect(page.balance()?.atomic).toBe("7")
  })

  it("posts a payment's block only with the balance read after it", async () => {
    vi.useFakeTimers()
    const said = new Map([[SENT.txHash, PENDING]])
    let reads = 0
    const held = account({
      // The read after the block takes a second to land.
      balance: () =>
        ++reads === 1
          ? Promise.resolve({ atomic: ATOMIC, symbol: "DAI", decimals: 18 })
          : new Promise((resolve) =>
              setTimeout(() => resolve({ atomic: 7n, symbol: "DAI", decimals: 18 }), 1_000),
            ),
    })
    const page = (open = running(holding(held, said)))
    await vi.advanceTimersByTimeAsync(0)
    await page.request("signIn", SIGN_IN)
    await vi.advanceTimersByTimeAsync(0)
    await page.request("send", PAYMENT)
    said.set(SENT.txHash, MINED)
    await vi.advanceTimersByTimeAsync(12_000)
    const settled = page.states.filter((state) => state.account?.payment?.step === "settled")
    expect(settled).not.toEqual([])
    expect(settled.map((state) => state.account?.balance?.atomic)).not.toContain(ATOMIC.toString())
  })

  it("posts a payment's block when the balance after it cannot be read", async () => {
    vi.useFakeTimers()
    const said = new Map([[SENT.txHash, PENDING]])
    let reads = 0
    const held = account({
      balance: () =>
        ++reads === 1
          ? Promise.resolve({ atomic: ATOMIC, symbol: "DAI", decimals: 18 })
          : new Promise(() => {}),
    })
    const page = (open = running(holding(held, said)))
    await vi.advanceTimersByTimeAsync(0)
    await page.request("signIn", SIGN_IN)
    await vi.advanceTimersByTimeAsync(0)
    await page.request("send", PAYMENT)
    said.set(SENT.txHash, MINED)
    await vi.advanceTimersByTimeAsync(25_000)
    expect(page.states.at(-1)?.account?.payment?.step).toBe("settled")
  })

  it("lists the link a paylink made once its block is found, ahead of the links' pass", async () => {
    vi.useFakeTimers()
    const said = new Map([[PAYLINK.txHash, PENDING]])
    const list = memoryStore<EngineActivity>({ items: [], complete: false })
    const made: ActivityItem = {
      id: PAYLINK.txHash,
      ts: 1,
      direction: "out",
      pending: false,
      kind: "paylink",
      state: "success",
      created: true,
      title: "Sent via paylink",
    }
    let chain: ActivityItem[] = []
    const held = account({
      activity: activity(
        list.readonly,
        () => {},
        () => list.set({ items: chain, complete: true }),
      ),
    })
    const page = (open = running(holding(held, said)))
    await vi.advanceTimersByTimeAsync(0)
    await page.request("signIn", SIGN_IN)
    await vi.advanceTimersByTimeAsync(0)
    expect(page.states.at(-1)?.account?.activity).toEqual({ items: [], complete: true })
    await page.request("createPaylink", '{"amount":"5"}')
    chain = [made]
    said.set(PAYLINK.txHash, MINED)
    // The links' pass comes every minute.
    await vi.advanceTimersByTimeAsync(10_000)
    expect(page.states.at(-1)?.account?.activity).toEqual({ items: [made], complete: true })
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
    const said = new Map([[SENT.txHash, PENDING]])
    // The account's signer and the app's prover, as the page wires them.
    const held = account({
      send: async (payment, op) => {
        page.payment.hear({ kind: "asked" })
        await signed.passed
        page.payment.hear({ kind: "signed" })
        await proved.passed
        page.payment.hear({ kind: "proved" })
        await taken.passed
        return took(SENT)(payment, op)
      },
    })
    page = open = running(holding(held, said))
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
    said.set(SENT.txHash, MINED)
    page.poll()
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
    page.poll()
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
    { name: "in a block", receipt: MINED, ends: { step: "settled", inBlock: true } },
    {
      name: "dropped",
      receipt: DROPPED,
      ends: {
        step: "failed",
        during: "sent",
        failure: { code: "tx.failed", detail: expect.stringContaining("dropped") },
      },
    },
    // In a block, but it changed nothing: never Sent. The receipt pass ends it as dropped.
    {
      name: "reverted",
      receipt: REVERTED,
      ends: {
        step: "failed",
        during: "sent",
        failure: { code: "tx.failed", detail: expect.stringContaining("reverted") },
      },
    },
  ])("posts a transaction $name, and takes the next payment", async ({ receipt, ends }) => {
    const said = new Map<string, Receipt>([[SENT.txHash, PENDING]])
    const page = (open = running(holding(account(), said)))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    await page.request("send", PAYMENT)
    said.set(SENT.txHash, receipt)
    page.poll()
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
    said.set(SENT.txHash, MINED)
    expect(await page.request("send", PAYMENT)).toEqual({ ok: true, value: SENT })
  })

  it("keeps a payment sent while no block has it, past the five minutes the page once waited", async () => {
    vi.useFakeTimers()
    const said = new Map([[SENT.txHash, PENDING]])
    const page = (open = running(holding(account(), said)))
    await vi.advanceTimersByTimeAsync(0)
    await page.request("signIn", SIGN_IN)
    await vi.advanceTimersByTimeAsync(0)
    await page.request("send", PAYMENT)
    await vi.advanceTimersByTimeAsync(6 * 60_000)
    expect(slice(page)).toMatchObject({ step: "sent", txHash: SENT.txHash })
    expect(page.states.map((state) => state.account?.payment?.step)).not.toContain("settled")
    expect(await page.request("send", PAYMENT)).toMatchObject({
      ok: false,
      failure: { code: "operation.running" },
    })
  })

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
    // Nothing was sent, so the payment leaves no operation either.
    expect(held.operations.view.get().records).toEqual([])
  })

  it("keeps the running payment when the page refuses a second one", async () => {
    const said = new Map([[SENT.txHash, PENDING]])
    const page = (open = running(holding(account(), said)))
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

describe("engine operations", () => {
  const PAYMENT = JSON.stringify({ amount: "5", tag: "bob" })
  const BOB = `0x${"2b".repeat(32)}`
  /** What the page's send records on its operation once the payee and amount are read. */
  const SEND_ROW = {
    kind: "send",
    payload: {
      networkId: ROLLUP,
      token: {
        address: "0xd",
        name: "DAI",
        symbol: "DAI",
        decimals: 18,
        logo: "",
        amount: 5,
        price: 0,
      },
      amountAtomic: "5000000000000000000",
      to: BOB,
      toTag: "bob",
    },
  } as const
  type Page = ReturnType<typeof running>
  const never = new Promise<never>(() => {})
  /** Where a send stops when iOS ends the app. */
  type Cut = "request" | "payee" | "proving" | "hash"
  /** A send that gets as far as `cut` on `page`, and no further. */
  const cutAt = (cut: Cut, page: () => Page) => async (_: unknown, op: PaymentOperation) => {
    if (cut === "request") return never
    await op.transfer(SEND_ROW)
    if (cut === "proving")
      void page().prover.turn((progress) => {
        progress.stage(ProvingStage.Proving, op.operationId)
        return never
      })
    if (cut === "hash") await op.sent(SENT.txHash)
    return never
  }
  const recordsOf = (held: OpenedAccount) => held.operations.view.get().records

  /** Runs a send on one page until `cut`, ends the page, and opens the account on the next. */
  async function killedAt(cut: Cut, said = new Map<string, Receipt>()) {
    const db = openDatabase(memoryBackend())
    let first!: Page
    const before = account({ send: cutAt(cut, () => first) }, db)
    first = running(holding(before))
    await first.settled()
    await first.request("signIn", SIGN_IN)
    void first.request("send", PAYMENT)
    await vi.waitFor(() => {
      const [record] = recordsOf(before)
      if (cut === "request") expect(record).toBeDefined()
      if (cut === "payee") expect(record?.kind).toBe("send")
      if (cut === "proving") expect(record?.provingStartedAt).toBeDefined()
      if (cut === "hash") expect(record?.state).toBe("sent")
    })
    first.stop()
    first.engine.close()
    const after = account({}, db)
    const next = (open = running(holding(after, said)))
    await next.settled()
    await next.request("signIn", SIGN_IN)
    return { after, next }
  }

  it("lists a send's operation from its request, and keeps it as the send's record", async () => {
    let page!: Page
    let take!: () => void
    const taken = new Promise<void>((resolve) => (take = resolve))
    const held = account({
      send: async (payment, op) => {
        await op.transfer(SEND_ROW)
        await taken
        return took(SENT)(payment, op)
      },
    })
    page = open = running(holding(held))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    const reply = page.request("send", PAYMENT)
    await vi.waitFor(() =>
      expect(recordsOf(held)).toMatchObject([{ state: "local", flow: "send", ...SEND_ROW }]),
    )
    take()
    await reply
    expect(recordsOf(held)).toMatchObject([{ state: "sent", txHash: SENT.txHash }])
    page.poll()
    await vi.waitFor(() =>
      expect(recordsOf(held)).toMatchObject([{ state: "settled", txHash: SENT.txHash }]),
    )
  })

  it("keeps a send that failed before its proof, failed, as its record", async () => {
    const held = account({
      send: async (_, op) => {
        await op.transfer(SEND_ROW)
        throw new WalletError("tx.failed")
      },
    })
    const page = (open = running(holding(held)))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    expect(await page.request("send", PAYMENT)).toMatchObject({ ok: false })
    expect(recordsOf(held)).toMatchObject([{ state: "failed", failure: { code: "tx.failed" } }])
  })

  it.each([
    {
      name: "fails a send cut off while it proved",
      cut: "proving",
      receipt: PENDING,
      ends: { state: "failed", cause: "interrupted" },
      read: false,
    },
    {
      name: "fails a send cut off before its proof, quietly",
      cut: "payee",
      receipt: PENDING,
      ends: { state: "failed", cause: "interrupted" },
      read: true,
    },
    {
      name: "settles a send cut off once the node had it, from its block",
      cut: "hash",
      receipt: MINED,
      ends: { state: "settled", txHash: SENT.txHash },
      read: false,
    },
    {
      name: "fails a send cut off once the node had it, once the node drops it",
      cut: "hash",
      receipt: DROPPED,
      ends: { state: "failed", cause: "dropped", txHash: SENT.txHash },
      read: false,
    },
  ] as const)("$name, at the next launch", async ({ cut, receipt, ends, read }) => {
    const { after } = await killedAt(cut, new Map([[SENT.txHash, receipt]]))
    await vi.waitFor(() => expect(recordsOf(after)).toMatchObject([{ ...SEND_ROW, ...ends }]))
    // Only a send cut off before its proof ends quietly, as read: it can have lost nothing.
    expect(recordsOf(after)[0]!.readAt !== undefined).toBe(read)
  })

  it("drops a send cut off before it read its payee, at the next launch", async () => {
    const { after } = await killedAt("request")
    await vi.waitFor(() => expect(recordsOf(after)).toEqual([]))
  })

  it("leaves a send that is still sent to the chain at the next launch, and takes a payment", async () => {
    const said = new Map([[SENT.txHash, PENDING]])
    const { after, next } = await killedAt("hash", said)
    next.poll()
    expect(await next.request("send", PAYMENT)).toEqual({ ok: true, value: SENT })
    expect(recordsOf(after)).toEqual(
      expect.arrayContaining([expect.objectContaining({ ...SEND_ROW, state: "sent" })]),
    )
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
            [method]: (_: unknown, op: PaymentOperation) => taken.then(() => took(value)(_, op)),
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
