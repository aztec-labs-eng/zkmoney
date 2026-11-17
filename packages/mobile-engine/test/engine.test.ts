import { createPace } from "@obsidion/core/cadence"
import { bestEffort, WalletError } from "@obsidion/core/errors"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  createCatchUp,
  createMilestones,
  createOperations,
  createProver,
  memoryBackend,
  memoryStore,
  openDatabase,
  queries,
  task,
  type ReadonlyStore,
} from "@obsidion/front-core"
import {
  NoWalletForPasskeyError,
  bytesToHex,
  encodeUserHandle,
  type PasskeyCreation,
} from "@obsidion/passkey-web"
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
import type { TagClaim } from "../src/app/claim"
import { createPasskey } from "../src/app/passkeyCreation"
import { serve, type PageEntry } from "../src/app/serve"
import type { AccountActivity } from "../src/app/activity"
import type {
  ActivityItem,
  EngineActivity,
  EngineContacts,
  EngineRegistration,
  EngineState,
  PasskeyAssertion,
  SignupAction,
} from "../src/protocol"
import { X, Y, read, registration } from "./support/passkeyAnswers"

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
const ASKS = { standard: 5n, earned_tag: 1n }
/** The claim server reserved the tag, and the account owes the deposit that registers it. */
const PENDING = {
  kind: "pending",
  oxideAccount: "0x00000000000000000000000000000000000000a1",
} as const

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

/** An account's name, as its identity holds it. */
const named = (tag?: string) => memoryStore<string | undefined>(tag).readonly

const account = (over: Partial<OpenedAccount> = {}): OpenedAccount => ({
  address: ADDRESS,
  operations: operations(),
  milestones: createMilestones({ catchUp: createCatchUp(), sinceLoad: () => 0 }),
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
  send: () => Promise.resolve({ ...SENT, included: Promise.resolve() }),
  createPaylink: () => Promise.resolve({ ...PAYLINK, included: Promise.resolve() }),
  createRequestLink: () => Promise.resolve(REQUEST_LINK),
  claim: async (_claim, onStage) => {
    onStage("claim")
    onStage("derive")
    return { ...PENDING, claim: {} as never }
  },
  name: named(),
  registration: {
    tasks: [],
    state: memoryStore<EngineRegistration | undefined>(undefined).readonly,
    act: () => Promise.resolve(null),
  },
  ...over,
})

const found = (held = account(), stale = false): FoundAccount => ({
  stale,
  open: () => Promise.resolve(held),
})

/** The claim server, at a URL `fetch` answers for in the sign-up's tests. */
const NAMES: BootedWallet["names"] = {
  config: { accountServiceUrl: "https://account-service.test" },
  chain: {
    oxideTuple: queries({ pace: createPace(), visible: memoryStore(true), now: Date.now })<
      [],
      OxideEnvTuple
    >("oxideTuple", { load: async () => ({ ensDomain: "obsidion.eth" } as OxideEnvTuple) })(),
  },
}

const booted = (over: Partial<BootedWallet> = {}): BootedWallet => ({
  store: "opfs",
  rollupAddress: ROLLUP,
  identity: "l1",
  blockNumber: () => Promise.resolve(BLOCK),
  find: () => Promise.resolve(found()),
  create: () => Promise.resolve(found()),
  stop: () => Promise.resolve(),
  names: NAMES,
  signupStore: openDatabase(memoryBackend()),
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
/** The facts as the page posts them, before any sign-up. */
const posted = {
  protocol: 1,
  ...facts,
  signup: {
    step: "landing",
    drawing: false,
    tagCheck: { typed: "", breaks: "empty", availability: "unknown", checking: false },
    price: { drawn: { atomic: "1", decimals: 18 }, own: { atomic: "5", decimals: 18 } },
  },
} as const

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
  runtimeVisible?: ReadonlyStore<boolean>,
  over: Partial<EngineDeps> = {},
) {
  const pace = createPace()
  const visible = memoryStore(true)
  const now = Date.now
  let reloads = 0
  const engine = createEngine({
    ...facts,
    asks: ASKS,
    gate: createProver({ now }),
    boot,
    query: queries({ pace, visible, now }),
    runtime: {
      db: openDatabase(memoryBackend()),
      visible: runtimeVisible ?? visible,
      pace,
      now,
      sinceLoad: () => performance.now(),
    },
    removeData,
    reload: () => void reloads++,
    ...BROWSER,
    ...over,
  })
  const states: EngineState[] = []
  const scope: { zkmEngine?: PageEntry } = {}
  const stop = serve(engine, scope, (state) => states.push(state))
  const settled = () => vi.waitFor(() => expect(states.at(-1)?.wallet).not.toBe("loading"))
  const request = async (method: string, params = "null") =>
    JSON.parse(await scope.zkmEngine!.request(method, params)) as unknown
  const balance = () => states.at(-1)?.account?.balance
  return { engine, states, stop, settled, request, balance, reloads: () => reloads }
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
      name: named("ada"),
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

  it("publishes the account's registration, names the account once its identity does, and runs its check", async () => {
    const registering = memoryStore<EngineRegistration | undefined>(undefined)
    const name = memoryStore<string | undefined>(undefined)
    let scans = 0
    let runs = 0
    const entry = task("registrationEntry", {
      needs: {},
      every: 60_000,
      run: async () => void runs++,
    })
    const held = account({
      name: name.readonly,
      replayDeposits: () => (scans++, Promise.resolve("stored")),
      registration: {
        tasks: [entry],
        state: registering.readonly,
        act: async (_action, wake) => (await wake(entry), null),
      },
    })
    const page = (open = running(holding(held)))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    const pending = { tag: "ada", stage: "reserved", paused: false, settled: false } as const
    registering.set(pending)
    await vi.waitFor(() => expect(page.states.at(-1)?.registration).toEqual(pending))
    expect(page.states.at(-1)?.account).not.toHaveProperty("tag")
    // A settled registration names the account once its identity, which its payments read, does.
    registering.set({ ...pending, stage: "received", settled: true })
    await vi.waitFor(() => expect(page.states.at(-1)?.registration?.settled).toBe(true))
    expect(page.states.at(-1)?.account).not.toHaveProperty("tag")
    name.set("ada")
    await vi.waitFor(() => expect(page.states.at(-1)?.account?.tag).toBe("ada"))
    await vi.waitFor(() => expect(runs).toBe(1))
    await vi.waitFor(() => expect(scans).toBe(1))
    expect(await page.request("registrationAction", '{"action":"checkAgain"}')).toEqual({
      ok: true,
      value: null,
    })
    // The check scans the account's deposits again before it reads the address.
    expect(scans).toBe(2)
    expect(runs).toBe(2)
  })

  it("starts no Runtime for a sign-in that lands after the engine closed", async () => {
    const visible = memoryStore(true)
    let watchers = 0
    const watched: ReadonlyStore<boolean> = {
      ...visible.readonly,
      subscribe(listener) {
        watchers++
        const off = visible.subscribe(listener)
        return () => {
          watchers--
          off()
        }
      },
    }
    let land!: (held: OpenedAccount) => void
    const opening: FoundAccount = { stale: false, open: () => new Promise((done) => (land = done)) }
    const page = running(
      () => Promise.resolve(booted({ find: () => Promise.resolve(opening) })),
      undefined,
      watched,
    )
    const reply = page.request("signIn", SIGN_IN)
    await vi.waitFor(() => expect(land).toBeDefined())
    page.stop()
    page.engine.close()
    land(account())
    expect(await reply).toMatchObject({ ok: false, failure: { code: "aborted" } })
    expect(watchers).toBe(0)
  })

  it("marks the first balance once it is read, and the deposits replayed once a pass does not fall short", async () => {
    vi.useFakeTimers()
    const passes: DepositPass[] = ["short", "settling"]
    const held = account({ replayDeposits: () => Promise.resolve(passes.shift() ?? "stored") })
    const page = (open = running(holding(held)))
    await vi.advanceTimersByTimeAsync(0)
    await page.request("signIn", SIGN_IN)
    await vi.advanceTimersByTimeAsync(0)
    expect(held.milestones.reached("firstBalance")).toBe(true)
    expect(held.milestones.reached("depositsReplayed")).toBe(false)
    // A pass that waits on L2 has stored every deposit the chain holds so far.
    await vi.advanceTimersByTimeAsync(20_000)
    expect(held.milestones.reached("depositsReplayed")).toBe(true)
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

  it("opens a sign-up that never paid once the tag the ledger holds is claimed again", async () => {
    const claims: unknown[] = []
    const outcomes = [
      () => Promise.reject(new WalletError("registration.claimConflict")),
      () => Promise.resolve({ ...PENDING, claim: {} as never }),
    ]
    const held = account({
      reserved: "ada",
      claim: async (claim) => (claims.push(claim), outcomes.shift()!()),
    })
    const page = (open = running(holding(held)))
    await page.settled()
    expect(await page.request("signIn", SIGN_IN)).toMatchObject({
      ok: false,
      failure: { code: "registration.claimConflict" },
    })
    expect(page.states.at(-1)?.account).toBeUndefined()
    // The claim pends until a deposit registers the tag, so the account opens with no name yet.
    expect(await page.request("signIn", SIGN_IN)).toEqual({ ok: true, value: { address: ADDRESS } })
    expect(claims).toEqual([
      { tag: "ada", asks: ASKS },
      { tag: "ada", asks: ASKS },
    ])
    expect(page.states.at(-1)?.account).toEqual(expect.objectContaining({ address: ADDRESS }))
    expect(page.states.at(-1)?.account).not.toHaveProperty("tag")
  })

  it("keeps a passkey's first answer through the PXE it empties for the account", async () => {
    const earliers: unknown[] = []
    const lookup = (stale: boolean) => (_: PasskeyAssertion, earlier?: PasskeyAssertion) => {
      earliers.push(earlier)
      return earlier
        ? Promise.resolve(found(account(), stale))
        : Promise.reject(new WalletError("account.unlockWithPasskey"))
    }
    const boots = [lookup(true), lookup(false)]
    const page = (open = running(() => Promise.resolve(booted({ find: boots.shift()! }))))
    await page.settled()
    expect(await page.request("signIn", SIGN_IN)).toMatchObject({
      ok: false,
      failure: { code: "account.unlockWithPasskey" },
    })
    expect(await page.request("signIn", SIGN_IN)).toMatchObject({ ok: true })
    expect(earliers).toEqual([undefined, ASSERTION, ASSERTION])
  })

  it("claims no reserved tag for a sign-in that lands after the engine closed", async () => {
    let land!: (held: OpenedAccount) => void
    const opening: FoundAccount = { stale: false, open: () => new Promise((done) => (land = done)) }
    const page = running(() => Promise.resolve(booted({ find: () => Promise.resolve(opening) })))
    const reply = page.request("signIn", SIGN_IN)
    await vi.waitFor(() => expect(land).toBeDefined())
    page.stop()
    page.engine.close()
    let claims = 0
    land(
      account({
        reserved: "ada",
        claim: async () => (claims++, { ...PENDING, claim: {} as never }),
      }),
    )
    expect(await reply).toMatchObject({ ok: false, failure: { code: "aborted" } })
    expect(claims).toBe(0)
  })

  it("drops the sign-up the wallet's store kept once an account signs in", async () => {
    const signupStore = openDatabase(memoryBackend())
    // An earlier launch's sign-up, whose passkey may have been made.
    await signupStore.write(async (w) => w.put("stash", JSON.stringify({ passkeyMade: "true" })))
    const page = (open = running(() => Promise.resolve(booted({ signupStore }))))
    await page.settled()
    expect(await page.request("signIn", SIGN_IN)).toMatchObject({ ok: true })
    await vi.waitFor(async () => expect(await signupStore.range("")).toEqual([]))
  })

  /** A wallet whose PXE holds another account, then the wallet booted after it. */
  const staleThenFresh = () => {
    const boots = [
      () => Promise.resolve(booted({ find: () => Promise.resolve(found(account(), true)) })),
      holding(account({ name: named("fresh") })),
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

describe("engine sign-in's tag", () => {
  const mismatch = () => new WalletError("onboarding.tagMismatch")
  /** An account whose passkey carries none of its tags: it opens as `opens` under "bob" alone. */
  const unnamed = (opens: () => FoundAccount = () => found(account({ name: named("bob") }))) =>
    ({
      stale: false,
      withTag: (tag) => {
        if (tag !== "bob") throw mismatch()
        return opens()
      },
      open: () => Promise.reject(new Error("an account opened with no tag")),
    } satisfies FoundAccount)
  const confirm = (tag: string) => JSON.stringify({ action: "confirmTag", tag })
  const CANCEL = JSON.stringify({ action: "cancel" })

  it("asks for the tag, refuses another, and opens the account under it with no second answer", async () => {
    const signupStore = openDatabase(memoryBackend())
    await signupStore.write(async (w) => w.put("stash", JSON.stringify({ passkeyMade: "true" })))
    let finds = 0
    const page = (open = running(() =>
      Promise.resolve(booted({ signupStore, find: async () => (finds++, unnamed()) })),
    ))
    await page.settled()
    expect(await page.request("signIn", SIGN_IN)).toEqual({ ok: true, value: { needsTag: true } })
    expect(page.states.at(-1)).toMatchObject({ signIn: { step: "needsTag", confirming: false } })
    expect(page.states.at(-1)?.account).toBeUndefined()

    expect(await page.request("signInAction", confirm("carol"))).toEqual({ ok: true, value: null })
    expect(page.states.at(-1)?.signIn).toEqual({
      step: "needsTag",
      confirming: false,
      refusal: "tagMismatch",
    })

    expect(await page.request("signInAction", confirm("bob"))).toEqual({ ok: true, value: null })
    const after = page.states.at(-1)
    expect(after?.account).toMatchObject({ address: ADDRESS, tag: "bob" })
    expect(after?.signIn).toBeUndefined()
    expect(finds).toBe(1)
    // The sign-in ends the sign-up, as one the passkey named does.
    await vi.waitFor(async () => expect(await signupStore.range("")).toEqual([]))
    expect(await page.request("signInAction", confirm("bob"))).toMatchObject({
      ok: false,
      failure: { code: "invariant" },
    })
  })

  it("keeps the account through a failed open, and lets another try open it", async () => {
    const opens = [
      () => Promise.reject(new WalletError("wallet.notReady")),
      () => Promise.resolve(account({ name: named("bob") })),
    ]
    const page = (open = running(() =>
      Promise.resolve(
        booted({ find: async () => unnamed(() => ({ stale: false, open: opens.shift()! })) }),
      ),
    ))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    expect(await page.request("signInAction", confirm("bob"))).toEqual({ ok: true, value: null })
    expect(page.states.at(-1)?.signIn).toMatchObject({
      step: "needsTag",
      confirming: false,
      failure: { code: "wallet.notReady" },
    })
    expect(page.states.at(-1)?.account).toBeUndefined()
    await page.request("signInAction", confirm("bob"))
    expect(page.states.at(-1)?.signIn).toBeUndefined()
    expect(page.states.at(-1)?.account).toMatchObject({ address: ADDRESS, tag: "bob" })
  })

  it("refuses another tag while one opens the account", async () => {
    let land!: (held: OpenedAccount) => void
    const opening: FoundAccount = { stale: false, open: () => new Promise((done) => (land = done)) }
    const page = (open = running(() =>
      Promise.resolve(booted({ find: async () => unnamed(() => opening) })),
    ))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    const first = page.request("signInAction", confirm("bob"))
    await vi.waitFor(() => expect(land).toBeDefined())
    expect(page.states.at(-1)?.signIn).toEqual({ step: "needsTag", confirming: true })
    expect(await page.request("signInAction", confirm("bob"))).toMatchObject({
      ok: false,
      failure: { code: "invariant" },
    })
    expect(await page.request("signIn", SIGN_IN)).toMatchObject({
      ok: false,
      failure: { code: "invariant" },
    })
    land(account({ name: named("bob") }))
    expect(await first).toEqual({ ok: true, value: null })
    expect(page.states.at(-1)?.account).toMatchObject({ tag: "bob" })
  })

  it("drops the account once the app makes a passkey, which it then signs with", async () => {
    const page = (open = running(() => Promise.resolve(booted({ find: async () => unnamed() }))))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    const recording = JSON.stringify({
      userHandle: bytesToHex(encodeUserHandle("ada")),
      created: registration(),
      read,
    })
    expect(await page.request("createPasskeyFromRecord", recording)).toEqual({
      ok: true,
      value: null,
    })
    expect(page.states.at(-1)?.signIn).toBeUndefined()
    expect(await page.request("signInAction", confirm("bob"))).toMatchObject({
      ok: false,
      failure: { code: "invariant" },
    })
  })

  it("keeps no account waiting once the engine closed", async () => {
    let lookUp!: (found: FoundAccount) => void
    const late = running(() =>
      Promise.resolve(booted({ find: () => new Promise((done) => (lookUp = done)) })),
    )
    const looking = late.request("signIn", SIGN_IN)
    await vi.waitFor(() => expect(lookUp).toBeDefined())
    late.engine.close()
    lookUp(unnamed())
    expect(await looking).toMatchObject({ ok: false, failure: { code: "aborted" } })
    expect(late.engine.state.get().signIn).toBeUndefined()
    late.stop()

    let land!: (held: OpenedAccount) => void
    const opening: FoundAccount = { stale: false, open: () => new Promise((done) => (land = done)) }
    const page = running(() =>
      Promise.resolve(booted({ find: async () => unnamed(() => opening) })),
    )
    await page.settled()
    await page.request("signIn", SIGN_IN)
    const confirming = page.request("signInAction", confirm("bob"))
    await vi.waitFor(() => expect(land).toBeDefined())
    page.engine.close()
    land(account({ name: named("bob") }))
    expect(await confirming).toMatchObject({ ok: false, failure: { code: "aborted" } })
    expect(page.engine.state.get().signIn).toBeUndefined()
    page.stop()
  })

  it("drops the account on cancel, and on another sign-in, even one that fails", async () => {
    const finds: (() => Promise<FoundAccount>)[] = [
      async () => unnamed(),
      async () => unnamed(),
      () => Promise.reject(new NoWalletForPasskeyError()),
    ]
    const page = (open = running(() => Promise.resolve(booted({ find: () => finds.shift()!() }))))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    expect(await page.request("signInAction", CANCEL)).toEqual({ ok: true, value: null })
    expect(page.states.at(-1)?.signIn).toBeUndefined()
    expect(await page.request("signInAction", confirm("bob"))).toMatchObject({
      ok: false,
      failure: { code: "invariant" },
    })

    await page.request("signIn", SIGN_IN)
    expect(page.states.at(-1)?.signIn).toBeDefined()
    expect(await page.request("signIn", SIGN_IN)).toMatchObject({ ok: false })
    expect(page.states.at(-1)?.signIn).toBeUndefined()
    expect(await page.request("signInAction", confirm("bob"))).toMatchObject({
      ok: false,
      failure: { code: "invariant" },
    })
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
    const held = account({ send: () => Promise.resolve(sends.shift()!) })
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
      return { ...SENT, included: Promise.resolve() }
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
    { method: "depositAction", params: '{"action":"address"}', boot: ready, reply: unknown },
    {
      method: "registrationAction",
      params: '{"action":"checkAgain"}',
      boot: ready,
      reply: unknown,
    },
    { method: "blockNumber", params: "{", boot: ready, reply: unknown },
  ])("$method($params) replies $reply.ok over the page's entry", async (request) => {
    const page = (open = running(request.boot))
    await page.settled()
    expect(await page.request(request.method, request.params)).toEqual(request.reply)
  })
})

describe("engine sign-up", () => {
  /** The claim server: it holds each draw until the test answers it, and says `status` of every tag. */
  function claimServer() {
    const draws: ((answer: Response) => void)[] = []
    const server = { status: "available", pending: () => draws.length }
    vi.stubGlobal("fetch", (url: string) => {
      const { pathname } = new URL(url)
      if (pathname === "/domain/draw") return new Promise<Response>((answer) => draws.push(answer))
      if (pathname === "/domain/available")
        return Promise.resolve(Response.json({ status: server.status }))
      return Promise.reject(new Error(`no route ${pathname}`))
    })
    return Object.assign(server, {
      /** Answers the next draw with `tag`, or fails it when there is none. */
      async draw(tag?: string) {
        await vi.waitFor(() => expect(draws.length).toBeGreaterThan(0))
        draws.shift()!(
          tag
            ? Response.json({ tag, nameHash: "0x01", grantToken: `grant-${tag}`, expiresAt: 1 })
            : Response.json({ error: "down" }, { status: 503 }),
        )
      },
    })
  }
  afterEach(() => vi.unstubAllGlobals())

  const signingUp = (boot = () => Promise.resolve(booted()), over: Partial<EngineDeps> = {}) => {
    const page = (open = running(boot, undefined, undefined, over))
    const act = (action: SignupAction | object) =>
      page.request("signupAction", JSON.stringify(action))
    return { ...page, act, signup: () => page.states.at(-1)?.signup }
  }
  /** Create Account, answered with `tag`. */
  const drawn = async (
    page: ReturnType<typeof signingUp>,
    server = claimServer(),
    tag = "brisk-otter",
  ) => {
    const started = page.act({ action: "start" })
    await server.draw(tag)
    expect(await started).toEqual({ ok: true, value: null })
    return server
  }

  it("draws a tag on Create Account once the wallet has started", async () => {
    const server = claimServer()
    let boot!: (wallet: BootedWallet) => void
    const page = signingUp(() => new Promise((resolve) => (boot = resolve)))
    const started = page.act({ action: "start" })
    await vi.waitFor(() => expect(page.signup()).toMatchObject({ step: "landing", drawing: true }))
    boot(booted())
    await server.draw("brisk-otter")
    expect(await started).toEqual({ ok: true, value: null })
    expect(page.signup()).toMatchObject({ step: "drawn", drawing: false, drawnTag: "brisk-otter" })
  })

  it("keeps the drawn tag, shuffles it for another, and starts over", async () => {
    const page = signingUp()
    const server = await drawn(page)
    await page.act({ action: "keep" })
    expect(page.signup()?.chosenTag).toEqual({ tag: "brisk-otter", paid: false })
    const shuffled = page.act({ action: "shuffle" })
    await server.draw("calm-heron")
    await shuffled
    expect(page.signup()).toMatchObject({ step: "drawn", drawnTag: "calm-heron" })
    expect(page.signup()?.chosenTag).toBeUndefined()
    await page.act({ action: "startOver" })
    expect(page.signup()).toMatchObject({ step: "landing", drawing: false })
    expect(page.signup()?.drawnTag).toBeUndefined()
  })

  it("keeps the drawn tag when a shuffle fails, and says why until the next action", async () => {
    const page = signingUp()
    const server = await drawn(page)
    const shuffled = page.act({ action: "shuffle" })
    await server.draw()
    expect(await shuffled).toEqual({ ok: true, value: null })
    expect(page.signup()).toMatchObject({
      step: "drawn",
      drawing: false,
      drawnTag: "brisk-otter",
      failure: { code: "unknown" },
    })
    await page.act({ action: "keep" })
    expect(page.signup()?.failure).toBeUndefined()
  })

  it("drops what a draw returns once the person has started over", async () => {
    const server = claimServer()
    const page = signingUp()
    const started = page.act({ action: "start" })
    await vi.waitFor(() => expect(server.pending()).toBe(1))
    await page.act({ action: "startOver" })
    expect(await started).toEqual({ ok: true, value: null })
    await server.draw("brisk-otter")
    // Time for the late answer to land, which must change nothing.
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(page.signup()).toMatchObject({ step: "landing", drawing: false })
    expect(page.signup()?.drawnTag).toBeUndefined()
  })

  it("checks the own tag as it is typed, and chooses it once it reads available", async () => {
    const page = signingUp()
    await drawn(page)
    await page.act({ action: "checkTag", tag: "ad-" })
    expect(page.signup()?.tagCheck).toEqual({
      typed: "ad-",
      breaks: "edgeHyphen",
      availability: "unknown",
      checking: false,
    })
    await page.act({ action: "checkTag", tag: "@Ada" })
    expect(page.signup()?.tagCheck).toEqual({
      typed: "ada",
      tag: "ada",
      availability: "unknown",
      checking: true,
    })
    await vi.waitFor(() =>
      expect(page.signup()?.tagCheck).toMatchObject({ availability: "available", checking: false }),
    )
    await page.act({ action: "chooseTag", tag: "ada" })
    expect(page.signup()?.chosenTag).toEqual({ tag: "ada", paid: true })
  })

  it("checks a tag typed before the wallet has started, once it has", async () => {
    claimServer()
    let boot!: (wallet: BootedWallet) => void
    const page = signingUp(() => new Promise((resolve) => (boot = resolve)))
    const checked = page.act({ action: "checkTag", tag: "ada" })
    // Past the check's debounce, which a probe before the boot would answer "unknown".
    await new Promise((resolve) => setTimeout(resolve, 500))
    boot(booted())
    expect(await checked).toEqual({ ok: true, value: null })
    await vi.waitFor(() =>
      expect(page.signup()?.tagCheck).toMatchObject({ availability: "available", checking: false }),
    )
  })

  it("refuses to choose a tag the claim server holds, or one other than the tag checked", async () => {
    const page = signingUp()
    const server = await drawn(page)
    server.status = "reserved"
    await page.act({ action: "checkTag", tag: "ada" })
    await vi.waitFor(() => expect(page.signup()?.tagCheck.availability).toBe("reserved"))
    const refused = { ok: false, failure: { code: "invariant", detail: expect.any(String) } }
    expect(await page.act({ action: "chooseTag", tag: "ada" })).toEqual(refused)
    server.status = "available"
    await page.act({ action: "checkTag", tag: "bob" })
    await vi.waitFor(() => expect(page.signup()?.tagCheck.availability).toBe("available"))
    expect(await page.act({ action: "chooseTag", tag: "ada" })).toEqual(refused)
    expect(page.signup()?.chosenTag).toBeUndefined()
  })

  it.each([{ action: "fly" }, { action: "checkTag", tag: 7 }, { action: "chooseTag" }])(
    "refuses %j, an action the bridge garbled",
    async (action) => {
      const page = signingUp()
      await page.settled()
      expect(await page.act(action)).toMatchObject({ ok: false, failure: { code: "invariant" } })
    },
  )

  describe("the passkey's account", () => {
    const made = (name: string) =>
      JSON.stringify({
        userHandle: bytesToHex(encodeUserHandle(name)),
        created: registration(),
        read,
      })
    const ok = { ok: true, value: null }
    const refused = { ok: false, failure: { code: "invariant", detail: expect.any(String) } }
    /** Picks `tag` as the own tag, which the claim server says is free. */
    const choose = async (page: ReturnType<typeof signingUp>, tag = "ada") => {
      await page.act({ action: "checkTag", tag })
      await vi.waitFor(() => expect(page.signup()?.tagCheck.availability).toBe("available"))
      expect(await page.act({ action: "chooseTag", tag })).toEqual(ok)
    }

    it("opens under the chosen tag and claims it, with each stage on the way", async () => {
      claimServer()
      const asked: PasskeyCreation[] = []
      const claims: TagClaim[] = []
      const held = account()
      const claimed = account({
        claim: (claim, onStage) => (claims.push(claim), held.claim(claim, onStage)),
      })
      const page = signingUp(() =>
        Promise.resolve(
          booted({ create: (passkey) => (asked.push(passkey), Promise.resolve(found(claimed))) }),
        ),
      )
      await choose(page)
      expect(await page.request("createPasskeyFromRecord", made("ada"))).toEqual(ok)
      expect(await page.act({ action: "create" })).toEqual(ok)
      expect(page.signup()).toMatchObject({
        step: "claimed",
        chosenTag: { tag: "ada", paid: true },
      })
      expect(claims).toEqual([{ tag: "ada", route: "paid", asks: ASKS }])
      expect(page.signup()?.stage).toBeUndefined()
      expect(page.states.at(-1)?.account?.address).toBe(ADDRESS)
      expect(asked.map((passkey) => passkey.created.pubkey)).toEqual([new Uint8Array([...X, ...Y])])
      // The recording's creation gave no PRF, so iOS's second sheet read it.
      const stages = page.states.map((state) => state.signup?.stage)
      expect(stages.filter((stage, i) => stage && stage !== stages[i - 1])).toEqual([
        "passkey",
        "confirming",
        "account",
        "reserving",
        "settingUp",
      ])
    })

    it("keeps the passkey when its account fails to open, and opens it on another try", async () => {
      claimServer()
      const opens = [
        () => Promise.reject(new WalletError("wallet.notReady")),
        () => Promise.resolve(found()),
      ]
      const page = signingUp(() => Promise.resolve(booted({ create: () => opens.shift()!() })))
      await choose(page)
      await page.request("createPasskeyFromRecord", made("ada"))
      expect(await page.act({ action: "create" })).toMatchObject({
        ok: false,
        failure: { code: "wallet.notReady" },
      })
      expect(page.signup()?.step).not.toBe("created")
      expect(page.signup()?.stage).toBeUndefined()
      expect(page.states.at(-1)?.account).toBeUndefined()
      expect(await page.act({ action: "create" })).toEqual(ok)
      expect(page.signup()?.step).toBe("claimed")
    })

    it("claims the tag again on Activate account once its claim failed", async () => {
      claimServer()
      const claims = [() => Promise.reject(new WalletError("registration.claimConflict"))]
      const held = account()
      const claiming = account({
        claim: (claim, onStage) => claims.shift()?.() ?? held.claim(claim, onStage),
      })
      const page = signingUp(() =>
        Promise.resolve(booted({ create: () => Promise.resolve(found(claiming)) })),
      )
      await choose(page)
      await page.request("createPasskeyFromRecord", made("ada"))
      expect(await page.act({ action: "create" })).toMatchObject({
        ok: false,
        failure: { code: "registration.claimConflict" },
      })
      expect(page.signup()).toMatchObject({ step: "created", refusal: "claimFailed" })
      expect(await page.act({ action: "claim" })).toEqual(ok)
      expect(page.signup()?.step).toBe("claimed")
    })

    /** A page whose passkeys iOS makes only when the test lets each one finish. */
    const slowly = (boot?: () => Promise<BootedWallet>) => {
      const waiting: (() => void)[] = []
      const page = signingUp(boot, {
        createPasskey: (ceremony, name) =>
          new Promise((resolve, reject) =>
            waiting.push(() => void BROWSER.createPasskey(ceremony, name).then(resolve, reject)),
          ),
      })
      /** Lets the passkey that has waited longest finish. */
      const finish = async () => {
        await vi.waitFor(() => expect(waiting.length).toBeGreaterThan(0))
        waiting.shift()!()
      }
      return { ...page, finish }
    }
    const remade = (credentialId: string) =>
      JSON.stringify({
        userHandle: bytesToHex(encodeUserHandle("ada")),
        created: registration({ credentialId }),
        read: { ...read, credentialId },
      })

    it("refuses to open an account, or make another passkey, while iOS makes one", async () => {
      claimServer()
      const asked: string[] = []
      const page = slowly(() =>
        Promise.resolve(
          booted({
            create: (passkey) => (
              asked.push(passkey.created.credentialId), Promise.resolve(found())
            ),
          }),
        ),
      )
      await choose(page)
      const first = page.request("createPasskeyFromRecord", remade("first"))
      await page.finish()
      expect(await first).toEqual(ok)
      const second = page.request("createPasskeyFromRecord", remade("second"))
      const busy = { ok: false, failure: { code: "operation.running", detail: expect.any(String) } }
      // The held passkey must not open while the app may yet switch its signer to the next one.
      expect(await page.act({ action: "create" })).toEqual(busy)
      expect(await page.request("createPasskeyFromRecord", remade("third"))).toEqual(busy)
      await page.finish()
      expect(await second).toEqual(ok)
      expect(await page.act({ action: "create" })).toEqual(ok)
      expect(asked).toEqual(["second"])
    })

    it("fails a passkey iOS finished after a sign-in, so the app keeps that account's signer", async () => {
      claimServer()
      const page = slowly()
      await page.settled()
      const making = page.request("createPasskeyFromRecord", made("ada"))
      expect(await page.request("signIn", SIGN_IN)).toMatchObject({ ok: true })
      await page.finish()
      // iOS saved that passkey, so the app tells the person it exists.
      expect(await making).toEqual({
        ok: false,
        failure: { code: "invariant", detail: expect.any(String), passkeyWritten: true },
      })
    })

    it("refuses with no tag chosen, no passkey made, or a passkey made for another name", async () => {
      claimServer()
      const page = signingUp()
      await page.settled()
      expect(await page.act({ action: "create" })).toEqual(refused)
      await choose(page)
      expect(await page.act({ action: "create" })).toEqual(refused)
      await page.request("createPasskeyFromRecord", made("bob"))
      expect(await page.act({ action: "create" })).toMatchObject({
        ok: false,
        failure: { code: "onboarding.tagMismatch" },
      })
      expect(page.signup()?.refusal).toBe("passkeyMismatch")
      expect(page.states.at(-1)?.account).toBeUndefined()
    })

    it("refuses every other action, another passkey and a sign-in once it is open", async () => {
      claimServer()
      const page = signingUp()
      await choose(page)
      await page.request("createPasskeyFromRecord", made("ada"))
      await page.act({ action: "create" })
      expect(await page.act({ action: "start" })).toEqual(refused)
      expect(await page.act({ action: "create" })).toEqual(refused)
      expect(await page.act({ action: "claim" })).toEqual(refused)
      expect(await page.request("createPasskeyFromRecord", made("ada"))).toEqual(refused)
      expect(await page.request("signIn", SIGN_IN)).toEqual(refused)
      expect(page.signup()?.step).toBe("claimed")
    })
  })

  it("refuses every action once an account has signed in, and stops publishing the sign-up", async () => {
    const page = signingUp(holding(account()))
    await page.settled()
    expect(await page.request("signIn", SIGN_IN)).toMatchObject({ ok: true })
    expect(page.signup()).toBeUndefined()
    for (const action of ["start", "claim"])
      expect(await page.act({ action })).toMatchObject({
        ok: false,
        failure: { code: "invariant" },
      })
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

  it("refuses a passkey once an account has signed in, since the app signs with the new one", async () => {
    const page = (open = running(holding(account())))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    expect(await page.request("createPasskeyFromRecord", recording(ADA))).toEqual(refused)
  })
})
