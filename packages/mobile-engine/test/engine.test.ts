import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { Grumpkin } from "@aztec-labs/foundation/crypto/grumpkin"
import { createPace } from "@obsidion/core/cadence"
import { Network } from "@obsidion/core/constants"
import { bestEffort, WalletError } from "@obsidion/core/errors"
import {
  createRequestLinks,
  encodeRequestInline,
  memoryBackend,
  memoryStore,
  openDatabase,
  paylinkView,
  queries,
  SHORT_LINK_GIVE_UP_MS,
  SHORT_LINK_RETRY_MS,
  type LinkView,
  type ReadonlyStore,
  type RegistryTagResolution,
  type RequestInlinePacket,
} from "@obsidion/front-core"
import { NoWalletForPasskeyError, bytesToHex, encodeUserHandle } from "@obsidion/passkey-web"
import {
  encodeLinkFragment,
  encodePaylinkInline,
  LINK_CLASS_REFUSAL,
  LinkKind,
} from "@obsidion/sdk"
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
import type { LinkReader } from "../src/app/links"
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

/** Ada's L2 address when she asked, and after a backup passkey moved her account. */
const PAYEE = `0x${"2c".repeat(32)}`
const PAYEE_MOVED = `0x${"3d".repeat(32)}`
const REQUEST_ID = `0x${"0a".repeat(32)}`
const L2_TOKEN = `0x${"1b".repeat(32)}`
/** Ada's request link for 12.50, as the web wallet mints one for this rollup. */
const request = (over: Partial<RequestInlinePacket> = {}) =>
  encodeRequestInline({
    requestId: REQUEST_ID,
    requesterTag: "ada",
    requesterAddress: PAYEE,
    amountAtomic: 12_500_000n,
    tokenAddress: L2_TOKEN,
    tokenDecimals: 6,
    networkId: ROLLUP,
    note: "lunch",
    expiresAt: Date.now() + 86_400_000,
    ...over,
  })
const registered = (l2Address: string): RegistryTagResolution => ({
  status: "resolved",
  account: `0x${"4e".repeat(20)}`,
  l2Address,
  rollupId: "1",
  sipaStealthPublicKey: { x: 1n, y: 2n },
  xmtpAddress: `0x${"5f".repeat(20)}`,
})
/** front-core's request links over a registry that names `resolution` for every name. */
const requestLinks = (
  resolution = registered(PAYEE),
  history: () => Promise<readonly string[]> = () => Promise.resolve([PAYEE, PAYEE_MOVED]),
) =>
  createRequestLinks({
    rollupAddress: ROLLUP,
    l2Token: L2_TOKEN,
    resolveTag: () => Promise.resolve(resolution),
    addressHistory: history,
  })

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
  send: () => Promise.resolve({ ...SENT, included: Promise.resolve() }),
  createPaylink: () => Promise.resolve({ ...PAYLINK, included: Promise.resolve() }),
  createRequestLink: () => Promise.resolve(REQUEST_LINK),
  requestLinks: requestLinks(),
  ...over,
})

const FRAGMENT = encodePaylinkInline({
  secret: new Fr(7n),
  paylinkType: "paylinkDirect",
  classId: new Fr(2n),
  chainId: 31337,
  fallbackKeyHash: new Fr(3n),
  rollupVersion: 1,
  escrowTagSecret: Grumpkin.generator,
})
const SEED = new Uint8Array(16).fill(9)
const SHORT = encodeLinkFragment(LinkKind.Paylink, SEED)
/** The escrow note's read of FRAGMENT, as front-core's `viewLink` gives it. */
const FUNDED: Omit<LinkView, "fragment"> = {
  status: "unclaimed",
  flavor: "direct",
  amount: "12.5",
  tokenAddress: `0x${"1b".repeat(32)}`,
  claimableFrom: 100,
  claimableUntil: 200,
  memo: "lunch",
  senderTag: "ada",
  txHash: "0x0f",
}
const CHAIN_NOW = 150

/**
 * A reader over front-core's link view, whose short link lands once `misses` lookups found nothing,
 * or is refused as one made with another version. A short request link lands as `announced`.
 */
function linkReader({ misses = 0, refuse = false, announced = "" } = {}) {
  let asked = 0
  let askedRequest = 0
  const viewed: string[] = []
  const reader: LinkReader = {
    view: paylinkView(queries({ pace: createPace(), visible: memoryStore(true), now: Date.now }), {
      facts: {
        network: Network.SANDBOX,
        l1ChainId: 31337,
        profileRollupVersion: "1",
        emailLockedLinks: false,
      },
      stash: { get: () => null, set: () => {}, remove: () => {} },
      view: (fragment) => (viewed.push(fragment), Promise.resolve({ ...FUNDED, fragment })),
      chainSeconds: () => Promise.resolve(CHAIN_NOW),
    }),
    resolveShort() {
      asked++
      if (refuse) return Promise.reject(new Error(LINK_CLASS_REFUSAL))
      return Promise.resolve(asked > misses ? FRAGMENT : undefined)
    },
    resolveShortRequest() {
      askedRequest++
      return Promise.resolve(askedRequest > misses && announced ? announced : undefined)
    },
  }
  return { reader, asked: () => asked, askedRequest: () => askedRequest, viewed }
}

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
  links: linkReader().reader,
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
  })
  const states: EngineState[] = []
  const scope: { zkmEngine?: PageEntry } = {}
  const stop = serve(engine, scope, (state) => states.push(state))
  const settled = () => vi.waitFor(() => expect(states.at(-1)?.wallet).not.toBe("loading"))
  const request = async (method: string, params = "null") =>
    JSON.parse(await scope.zkmEngine!.request(method, params)) as unknown
  const balance = () => states.at(-1)?.account?.balance
  const hear = (event: AppEvent) => scope.zkmEngine!.lifecycle(event)
  return { engine, states, stop, settled, request, balance, hear, holds, reloads: () => reloads }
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
    const sends = [
      { ...SENT, included },
      { ...SENT, included: Promise.resolve() },
    ]
    const page = (open = running(holding(account({ send: () => Promise.resolve(sends.shift()!) }))))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    // The node has the first payment, and no block does yet.
    expect(await page.request("send", PAYMENT)).toEqual({ ok: true, value: SENT })
    expect(await page.request("createPaylink", '{"amount":"5"}')).toEqual(IN_FLIGHT)
    expect(await page.request("send", PAYMENT)).toEqual(IN_FLIGHT)
    include()
    await vi.waitFor(async () =>
      expect(await page.request("send", PAYMENT)).toEqual({ ok: true, value: SENT }),
    )
  })

  it("takes the next payment after one the page refused", async () => {
    const sends = [
      () => Promise.reject(new WalletError("tx.failed")),
      () => Promise.resolve({ ...SENT, included: Promise.resolve() }),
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
    let include!: () => void
    const included = new Promise<void>((resolve) => (include = resolve))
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
            [method]: () => taken.then(() => ({ ...value, included: Promise.resolve() })),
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
    {
      method: "openLink",
      params: JSON.stringify({ url: `https://zk.money/p#${FRAGMENT}` }),
      boot: () => Promise.reject(new WalletError("wallet.notReady")),
      reply: { ok: true, value: null },
    },
    {
      method: "closeLink",
      params: "null",
      boot: () => Promise.reject(new WalletError("wallet.notReady")),
      reply: { ok: true, value: null },
    },
    { method: "constructor", params: "null", boot: ready, reply: unknown },
    { method: "blockNumber", params: "{", boot: ready, reply: unknown },
  ])("$method($params) replies $reply.ok over the page's entry", async (request) => {
    const page = (open = running(request.boot))
    await page.settled()
    expect(await page.request(request.method, request.params)).toEqual(request.reply)
  })
})

describe("classifyInput", () => {
  const text = (value: string) => JSON.stringify({ text: value })

  it("reads a text on a page whose wallet has not started", async () => {
    const page = (open = running(() => Promise.reject(new WalletError("wallet.notReady"))))
    await page.settled()
    expect(await page.request("classifyInput", text("@bob"))).toEqual({
      ok: true,
      value: { kind: "search", tag: "bob" },
    })
  })

  it("reads a text against the signed-in account", async () => {
    const page = (open = running(holding(account({ tag: "bob" }))))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    expect(await page.request("classifyInput", text("@bob"))).toEqual({
      ok: true,
      value: { kind: "error", reason: "ownTag" },
    })
    expect(await page.request("classifyInput", text(ADDRESS))).toEqual({
      ok: true,
      value: { kind: "error", reason: "ownAddress" },
    })
  })
})

describe("openLink", () => {
  const url = (value: string) => JSON.stringify({ url: value })
  /** The view the app is shown of FRAGMENT's read. */
  const shown = {
    flavor: "direct",
    status: "unclaimed",
    amount: "12.5",
    memo: "lunch",
    senderTag: "ada",
    tx: "0x0f",
    claimableFrom: 100,
    claimableUntil: 200,
    chainNow: CHAIN_NOW,
    noteRead: true,
  }
  const resolving = { flavor: "direct", status: "resolving", noteRead: false }
  const linkOf = (page: { states: EngineState[] }) => page.states.at(-1)?.openLink
  afterEach(() => vi.restoreAllMocks())

  it("opens a link before any account signs in, and shows none of it", async () => {
    vi.useFakeTimers()
    const said: unknown[] = []
    for (const method of ["log", "info", "debug", "warn", "error"] as const)
      vi.spyOn(console, method).mockImplementation((...args) => void said.push(...args))
    const links = linkReader()
    const page = (open = running(() => Promise.resolve(booted({ links: links.reader }))))
    await vi.advanceTimersByTimeAsync(0)
    expect(await page.request("openLink", url(`https://wallet.zk.money/link#${FRAGMENT}`))).toEqual(
      {
        ok: true,
        value: null,
      },
    )
    await vi.advanceTimersByTimeAsync(0)
    expect(linkOf(page)).toEqual({ id: expect.any(String), ...shown })
    expect(page.states.at(-1)?.account).toBeUndefined()
    expect(links.viewed).toEqual([FRAGMENT])
    const heard = JSON.stringify([page.states, said])
    expect(heard).not.toContain(FRAGMENT)
    expect(heard).not.toContain(FUNDED.tokenAddress)
  })

  it("opens a link while the wallet boots, once it has", async () => {
    let boot!: (wallet: BootedWallet) => void
    const page = (open = running(() => new Promise((resolve) => (boot = resolve))))
    await page.request("openLink", url(`https://zk.money/p#${FRAGMENT}`))
    expect(linkOf(page)).toEqual({ id: expect.any(String), ...resolving })
    boot(booted())
    await vi.waitFor(() => expect(linkOf(page)?.status).toBe("unclaimed"))
  })

  it("opens a link on the legacy claim page", async () => {
    const page = (open = running(() => Promise.resolve(booted())))
    await page.settled()
    await page.request("openLink", url(`https://paylink.zk.money/claim#${FRAGMENT}`))
    await vi.waitFor(() => expect(linkOf(page)).toEqual({ id: expect.any(String), ...shown }))
  })

  it("looks a short link up every 5 s, and opens it once its transaction lands", async () => {
    vi.useFakeTimers()
    const links = linkReader({ misses: 2 })
    const page = (open = running(() => Promise.resolve(booted({ links: links.reader }))))
    await vi.advanceTimersByTimeAsync(0)
    await page.request("openLink", url(`https://zk.money/p#${SHORT}`))
    await vi.advanceTimersByTimeAsync(0)
    const id = linkOf(page)?.id
    expect(linkOf(page)).toEqual({ id, ...resolving })
    await vi.advanceTimersByTimeAsync(SHORT_LINK_RETRY_MS)
    expect(links.asked()).toBe(2)
    expect(linkOf(page)).toEqual({ id, ...resolving })
    await vi.advanceTimersByTimeAsync(SHORT_LINK_RETRY_MS)
    expect(links.asked()).toBe(3)
    expect(linkOf(page)).toEqual({ id, ...shown })
    expect(JSON.stringify(page.states)).not.toContain(SHORT)
  })

  it("refuses a short link made with another version, and looks no further", async () => {
    vi.useFakeTimers()
    const links = linkReader({ refuse: true })
    const page = (open = running(() => Promise.resolve(booted({ links: links.reader }))))
    await vi.advanceTimersByTimeAsync(0)
    await page.request("openLink", url(`https://zk.money/p#${SHORT}`))
    await vi.advanceTimersByTimeAsync(0)
    expect(linkOf(page)).toEqual({ id: expect.any(String), ...resolving, status: "refused" })
    await vi.advanceTimersByTimeAsync(10 * SHORT_LINK_RETRY_MS)
    expect(links.asked()).toBe(1)
  })

  it("gives a short link up when its transaction has not landed in ten minutes", async () => {
    vi.useFakeTimers()
    const links = linkReader({ misses: Infinity })
    const page = (open = running(() => Promise.resolve(booted({ links: links.reader }))))
    await vi.advanceTimersByTimeAsync(0)
    await page.request("openLink", url(`https://zk.money/p#${SHORT}`))
    await vi.advanceTimersByTimeAsync(SHORT_LINK_GIVE_UP_MS)
    expect(linkOf(page)).toEqual({ id: expect.any(String), ...resolving, status: "notFound" })
    const asked = links.asked()
    await vi.advanceTimersByTimeAsync(10 * SHORT_LINK_RETRY_MS)
    expect(links.asked()).toBe(asked)
  })

  it.each([
    ["a fragment cut short", "malformed", `https://wallet.zk.money/link#${FRAGMENT.slice(0, 20)}`],
    [
      "a request link",
      "refused",
      `https://zk.money/r#${encodeLinkFragment(LinkKind.Request, SEED)}`,
    ],
    ["a link on another host", "refused", `https://zk.money.example.com/p#${FRAGMENT}`],
    ["text that is not a URL", "refused", "zk.money"],
  ])("shows %s as %s, and reads nothing", async (_, status, link) => {
    const links = linkReader()
    const page = (open = running(() => Promise.resolve(booted({ links: links.reader }))))
    await page.settled()
    expect(await page.request("openLink", url(link))).toEqual({ ok: true, value: null })
    expect(linkOf(page)).toEqual({ id: expect.any(String), ...resolving, status })
    expect(links.viewed).toEqual([])
  })

  it("replaces an open link with the next, and closes it on closeLink", async () => {
    vi.useFakeTimers()
    const links = linkReader({ misses: Infinity })
    const page = (open = running(() => Promise.resolve(booted({ links: links.reader }))))
    await vi.advanceTimersByTimeAsync(0)
    await page.request("openLink", url(`https://zk.money/p#${SHORT}`))
    const first = linkOf(page)?.id
    await page.request("openLink", url(`https://zk.money/p#${FRAGMENT}`))
    await vi.advanceTimersByTimeAsync(0)
    expect(linkOf(page)).toEqual({ id: expect.not.stringMatching(first!), ...shown })
    const asked = links.asked()
    expect(await page.request("closeLink")).toEqual({ ok: true, value: null })
    await vi.advanceTimersByTimeAsync(0)
    expect(linkOf(page)).toBeUndefined()
    await vi.advanceTimersByTimeAsync(10 * SHORT_LINK_RETRY_MS)
    expect(links.asked()).toBe(asked)
  })
})

describe("pendingLink", () => {
  const url = (value: string) => JSON.stringify({ url: value })
  const latest = (page: { states: EngineState[] }) => page.states.at(-1)
  /** A page with a link opened before any account signed in. */
  async function openedSignedOut() {
    const page = (open = running(() => Promise.resolve(booted())))
    await page.settled()
    await page.request("openLink", url(`https://wallet.zk.money/link#${FRAGMENT}`))
    await vi.waitFor(() => expect(latest(page)?.openLink?.status).toBe("unclaimed"))
    return { page, id: latest(page)!.openLink!.id }
  }

  it("keeps a link opened signed out pending through sign-in, still open", async () => {
    const { page, id } = await openedSignedOut()
    expect(latest(page)?.pendingLink).toEqual({ id })
    expect(await page.request("signIn", SIGN_IN)).toMatchObject({ ok: true })
    await vi.waitFor(() => expect(latest(page)?.account).toBeDefined())
    expect(latest(page)?.pendingLink).toEqual({ id })
    expect(latest(page)?.openLink).toMatchObject({ id, status: "unclaimed", amount: "12.5" })
    expect(JSON.stringify(page.states)).not.toContain(FRAGMENT)
  })

  it("holds no pending link for a link opened signed in, and drops one it replaces", async () => {
    const { page } = await openedSignedOut()
    await page.request("signIn", SIGN_IN)
    await page.request("openLink", url(`https://zk.money/p#${FRAGMENT}`))
    await vi.waitFor(() => expect(latest(page)?.openLink?.status).toBe("unclaimed"))
    expect(latest(page)?.pendingLink).toBeUndefined()
  })

  it("forgets the pending link on forgetPendingLink, and leaves it open", async () => {
    const { page, id } = await openedSignedOut()
    await page.request("signIn", SIGN_IN)
    expect(await page.request("forgetPendingLink")).toEqual({ ok: true, value: null })
    expect(latest(page)?.pendingLink).toBeUndefined()
    expect(latest(page)?.openLink?.id).toBe(id)
  })

  it("forgets the pending link when the app closes it", async () => {
    const { page } = await openedSignedOut()
    await page.request("closeLink")
    expect(latest(page)?.openLink).toBeUndefined()
    expect(latest(page)?.pendingLink).toBeUndefined()
  })

  it("forgets the pending link on sign-out", async () => {
    const { page } = await openedSignedOut()
    await page.request("signIn", SIGN_IN)
    await page.request("signOut")
    expect(latest(page)?.pendingLink).toBeUndefined()
    expect(latest(page)?.openLink).toBeUndefined()
    expect(page.reloads()).toBe(1)
  })
})

describe("openRequestLink", () => {
  const url = (value: string) => JSON.stringify({ url: value })
  const latest = (page: { states: EngineState[] }) => page.states.at(-1)
  /** Ada's request as the app is shown it. */
  const asked = {
    tag: "ada",
    amount: { atomic: "12500000", decimals: 6 },
    note: "lunch",
    requestId: REQUEST_ID,
    requesterPin: PAYEE,
    standing: false,
  }
  const SHORT_REQUEST = encodeLinkFragment(LinkKind.Request, SEED)

  /** A page signed in to an account that opens request links with `links`, over `reader`. */
  async function signedIn(links = requestLinks(), reader = linkReader().reader) {
    const held = account({ requestLinks: links })
    const page = (open = running(() =>
      Promise.resolve(booted({ links: reader, find: () => Promise.resolve(found(held)) })),
    ))
    await vi.advanceTimersByTimeAsync(0)
    await page.request("signIn", SIGN_IN)
    return page
  }

  it.each([
    ["a request link", `https://wallet.zk.money/request#${request()}`],
    ["a pay page's request", `https://zk.money/pay/ada#${request()}`],
  ])("opens %s for the signed-in account to pay", async (_, link) => {
    vi.useFakeTimers()
    const page = await signedIn()
    expect(await page.request("openRequestLink", url(link))).toEqual({
      ok: true,
      value: { request: asked },
    })
  })

  it("opens a bare pay page as a standing request for any amount", async () => {
    vi.useFakeTimers()
    const page = await signedIn()
    expect(await page.request("openRequestLink", url("https://zk.money/pay/ada"))).toEqual({
      ok: true,
      value: { request: { tag: "ada", requestId: expect.any(String), standing: true } },
    })
  })

  it.each([
    ["expired", requestLinks(), request({ expiresAt: Date.now() - 1 })],
    ["wrongNetwork", requestLinks(), request({ networkId: "0xother" })],
    ["wrongToken", requestLinks(), request({ tokenAddress: `0x${"1c".repeat(32)}` })],
    ["unknownPayee", requestLinks({ status: "notFound" }), request()],
    ["notUpgraded", requestLinks({ status: "staleRollup" }), request()],
    ["requesterMoved", requestLinks(registered(PAYEE_MOVED)), request()],
    [
      "requesterChanged",
      requestLinks(registered(PAYEE_MOVED), () => Promise.resolve([PAYEE_MOVED])),
      request(),
    ],
    [
      "requesterMismatch",
      requestLinks(registered(PAYEE_MOVED), () => Promise.reject(new Error("archive state"))),
      request(),
    ],
  ])("refuses a link as %s", async (problem, links, fragment) => {
    vi.useFakeTimers()
    const page = await signedIn(links)
    expect(
      await page.request("openRequestLink", url(`https://zk.money/request#${fragment}`)),
    ).toEqual({ ok: true, value: { problem } })
  })

  it.each([
    ["a paylink", `https://zk.money/p#${FRAGMENT}`],
    ["a pay page whose request names another payee", `https://zk.money/pay/bob#${request()}`],
    ["a link on another host", `https://zk.money.example.com/request#${request()}`],
  ])("refuses %s as unreadable", async (_, link) => {
    vi.useFakeTimers()
    const page = await signedIn()
    expect(await page.request("openRequestLink", url(link))).toEqual({
      ok: true,
      value: { problem: "unreadable" },
    })
  })

  it("looks a short request link up every 5 s, and opens its request once its transaction lands", async () => {
    vi.useFakeTimers()
    const links = linkReader({ misses: 2, announced: request() })
    const page = await signedIn(requestLinks(), links.reader)
    const reply = page.request("openRequestLink", url(`https://zk.money/r#${SHORT_REQUEST}`))
    await vi.advanceTimersByTimeAsync(SHORT_LINK_RETRY_MS)
    expect(links.askedRequest()).toBe(2)
    await vi.advanceTimersByTimeAsync(SHORT_LINK_RETRY_MS)
    expect(await reply).toEqual({ ok: true, value: { request: asked } })
    expect(links.askedRequest()).toBe(3)
  })

  it("replies pending for a short request link whose transaction has not landed in ten minutes", async () => {
    vi.useFakeTimers()
    const links = linkReader({ misses: Infinity })
    const page = await signedIn(requestLinks(), links.reader)
    const reply = page.request("openRequestLink", url(`https://zk.money/r#${SHORT_REQUEST}`))
    await vi.advanceTimersByTimeAsync(SHORT_LINK_GIVE_UP_MS)
    expect(await reply).toEqual({ ok: true, value: { pending: true } })
    const lookups = links.askedRequest()
    await vi.advanceTimersByTimeAsync(10 * SHORT_LINK_RETRY_MS)
    expect(links.askedRequest()).toBe(lookups)
  })

  it("stops looking a short request link up once the app closes it", async () => {
    vi.useFakeTimers()
    const links = linkReader({ misses: Infinity })
    const page = await signedIn(requestLinks(), links.reader)
    const reply = page.request("openRequestLink", url(`https://zk.money/r#${SHORT_REQUEST}`))
    await vi.advanceTimersByTimeAsync(SHORT_LINK_RETRY_MS)
    await page.request("closeLink")
    expect(await reply).toEqual({
      ok: false,
      failure: { code: "aborted", detail: expect.any(String) },
    })
    const lookups = links.askedRequest()
    await vi.advanceTimersByTimeAsync(10 * SHORT_LINK_RETRY_MS)
    expect(links.askedRequest()).toBe(lookups)
  })

  it("keeps a request link opened signed out pending, in place of the open link, and opens it once signed in", async () => {
    vi.useFakeTimers()
    const page = (open = running(() => Promise.resolve(booted())))
    await vi.advanceTimersByTimeAsync(0)
    await page.request("openLink", url(`https://zk.money/p#${FRAGMENT}`))
    await vi.advanceTimersByTimeAsync(0)
    const paylink = latest(page)?.openLink?.id
    const link = url(`https://zk.money/request#${request()}`)
    expect(await page.request("openRequestLink", link)).toEqual({
      ok: true,
      value: { pending: true },
    })
    const pending = latest(page)?.pendingLink?.id
    expect(pending).toEqual(expect.not.stringMatching(paylink!))
    expect(latest(page)?.openLink).toBeUndefined()
    await page.request("signIn", SIGN_IN)
    await vi.advanceTimersByTimeAsync(0)
    expect(latest(page)?.pendingLink).toEqual({ id: pending })
    expect(await page.request("openRequestLink", link)).toEqual({
      ok: true,
      value: { request: asked },
    })
    expect(latest(page)?.pendingLink).toBeUndefined()
  })

  it("keeps no pending mark for a link opened signed out that asks to pay nothing", async () => {
    vi.useFakeTimers()
    const page = (open = running(() => Promise.resolve(booted())))
    await vi.advanceTimersByTimeAsync(0)
    expect(await page.request("openRequestLink", url(`https://zk.money/p#${FRAGMENT}`))).toEqual({
      ok: true,
      value: { problem: "unreadable" },
    })
    expect(latest(page)?.pendingLink).toBeUndefined()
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
