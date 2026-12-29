import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { Grumpkin } from "@aztec-labs/foundation/crypto/grumpkin"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { createPace } from "@obsidion/core/cadence"
import {
  APPLE_ICLOUD_AAGUIDS,
  GPM_AAGUID,
  YUBIKEY_5_SERIES_NFC_AAGUID,
} from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import { BackupCredentialIdLengthError } from "@obsidion/sdk"
import {
  loadTicketSignupAccount,
  matchWireNameHash,
  memoryBackend,
  memoryStore,
  openDatabase,
  peekTicketSignup,
  type MemoryBackend,
  type NameAvailability,
  type TicketSignupStash,
  type OperationRecord,
  type QueryState,
  type ReadonlyStore,
} from "@obsidion/front-core/headless"
import {
  backupRefused,
  bytesToHex,
  encodeUserHandle,
  providerNameFor,
  type BackupPasskeyCreation,
  type PasskeyCeremony,
  type PasskeyCreation,
} from "@obsidion/passkey-web"
import { encodePaylinkInline } from "@obsidion/sdk"
import { linkIdentity } from "@obsidion/wallet-features/flows/paylink/linkIdentity"
import { ticketSignupAttempt } from "@obsidion/wallet-features/flows/paylink/ticketSignup"
import { errorCopy } from "@obsidion/wallet-features/errorCatalog"
import { namehash } from "viem"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  createEngine,
  PAGE_LOSS_TITLE,
  PASSKEY_UNVERIFIED_TITLE,
  type BootedWallet,
  type Engine,
  type EngineDeps,
  type FoundAccount,
  type OpenedAccount,
} from "../src/app/engine"
import { createLifecycle } from "../src/app/lifecycle"
import { createPasskey } from "../src/app/passkeyCreation"
import { phoneKeyCreation } from "../src/app/phoneKey"
import { createPaymentStage } from "../src/app/paymentStage"
import { openPayments, type PaymentsDeps } from "../src/app/payments"
import { openQueued } from "../src/app/queued"
import { serve, type PageEntry } from "../src/app/serve"
import { signIn } from "../src/app/signIn"
import type { AccountActivity } from "../src/app/activity"
import { pageUsage } from "../src/platform/usage"
import { passkeyUnverified } from "../src/platform/passkeyCeremony"
import type { BridgedSession } from "../src/app/bridged"
import type {
  AppEvent,
  EngineActivity,
  EngineBalance,
  EngineInvest,
  EngineSavings,
  EngineContacts,
  EnginePrefs,
  EngineState,
  KeptAccount,
  OperationView,
  PasskeyAssertion,
  PhoneKeySignIn,
  PaymentRun,
  RecordsView,
  RequestLinkShare,
} from "../src/protocol"
import { accountOf, chain, handleNaming, passkey } from "./support/signInWorld"
import type { AccountKeeper, PhoneKeyHost } from "../src/platform/host"
import { read, registration } from "./support/passkeyAnswers"
import { boundPasskey, openLinkClaims } from "../src/app/linkClaim"
import { memoryTabStash } from "../src/platform/mobilePlatform"
import { ticketKeys } from "../src/platform/ticketKeys"
import { sessionOf } from "./support/keyAddSession"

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
/** The tag a sign-up draws, and the grant its claim spends. */
const DRAWN = "brave-otter-42"
const GRANT = "grant"
/** The phone key slot of the account a sign-up makes. */
const SLOT = "ab".repeat(16)
/** A new passkey, as the app's sheet makes it. The fake wallet reads none of it. */
const CREATION = { created: { credentialId: "new" } } as PasskeyCreation
/** What the app kept of the account a passkey opened. */
const KEPT: KeptAccount = {
  version: 1,
  msk: `0x${"0a".repeat(32)}`,
  address: ADDRESS,
  pubkeyHex: "ab".repeat(64),
  passkeys: ["ab".repeat(64)],
  tag: "ada",
  credentialId: "id",
}
const REOPEN = JSON.stringify(KEPT)
/** `KEPT` moved to the key set a key's add switched it to. */
const MOVED: KeptAccount = { ...KEPT, address: "0x0b", passkeys: [KEPT.pubkeyHex, "cd".repeat(64)] }

const SENT = { txHash: "0x01" }
const PAYLINK = { txHash: "0x02", url: "https://wallet.test/link#a" }
const REQUEST_LINK = { url: "https://wallet.test/pay/ada#b", id: "request-1" }
const SHORT_REQUEST_LINK = "https://wallet.test/request#c"

const NOTHING_YET: EngineActivity = { items: [], complete: true }
const NO_SAVINGS: EngineSavings = { shown: false, complete: true, lines: [] }
const NO_INVEST: EngineInvest = {
  open: false,
  available: false,
  complete: true,
  failed: false,
  lines: [],
}
const NOTHING_ARRIVING = { main: 0n, savings: 0n, savingsInto: new Map(), vaultSwapping: new Map() }
const NOBODY: EngineContacts = { all: [], l1Wallets: [], recent: [], complete: true }

const activity = (list: ReadonlyStore<EngineActivity>): AccountActivity => ({
  list,
  chats: memoryStore({ byTag: {}, nonContact: [], complete: true }).readonly,
  asks: memoryStore([]).readonly,
  asked: memoryStore<string[] | undefined>(undefined).readonly,
  madeLink: () => undefined,
  arriving: memoryStore(NOTHING_ARRIVING).readonly,
})

/** The Session's payments, each made at once unless `over` says otherwise. */
const bridged = (
  over: {
    send?: BridgedSession["payments"]["send"]["run"]
    createPaylink?: BridgedSession["payments"]["createPaylink"]["run"]
    cancelPaylink?: BridgedSession["payments"]["cancelPaylink"]["run"]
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
    cancelPaylink: {
      flow: "paylink-reclaim",
      run: over.cancelPaylink ?? (() => Promise.resolve(SENT)),
      about: () => ({ amount: "5" }),
    },
    withdraw: { flow: "withdraw", run: () => Promise.resolve(SENT) },
    investWithdraw: { flow: "withdraw", run: () => Promise.resolve(SENT) },
    moveSavings: {
      flow: "savings",
      run: () => Promise.resolve(SENT),
      about: () => ({ amount: "21", move: "out" }),
    },
  },
  prepare: () => Promise.resolve(),
  lastPayment: () => Promise.resolve(undefined),
})

const account = (over: Partial<OpenedAccount> = {}): OpenedAccount => ({
  address: ADDRESS,
  activity: activity(memoryStore(NOTHING_YET).readonly),
  savings: memoryStore(NO_SAVINGS).readonly,
  invest: memoryStore(NO_INVEST).readonly,
  readInvest: async () => {},
  investChart: async () => ({ failed: true }),
  investMarket: async () => null,
  investDeposit: async () => {
    throw new Error("no Invest deposit")
  },
  investDeposits: memoryStore(undefined).readonly,
  quoteInvestWithdrawal: async () => {
    throw new Error("no Invest withdrawal")
  },
  notifications: {
    list: memoryStore({ items: [], requests: [] }).readonly,
    action: () => null,
    close: () => {},
  },
  contacts: {
    list: memoryStore(NOBODY).readonly,
    addContact: () => Promise.resolve("added"),
    renameContact: () => Promise.resolve(null),
    removeContact: () => Promise.resolve(null),
    renameL1Wallet: () => Promise.resolve(null),
  },
  requests: {
    declineRequest: () => Promise.resolve(true),
    cancelRequest: () => Promise.resolve(true),
    remindRequest: () => Promise.resolve(true),
  },
  deposits: {
    tokens: () => Promise.resolve([]),
    address: () => Promise.reject(new Error("no deposit address")),
    list: memoryStore({ records: [], loaded: true, failed: false }).readonly,
  },
  balance: memoryStore<EngineBalance | undefined>({ ...DAI, complete: true }).readonly,
  registering: memoryStore(false).readonly,
  registrationOwed: memoryStore(false).readonly,
  railPending: memoryStore(false).readonly,
  unregistered: memoryStore(false).readonly,
  refresh: () => Promise.resolve(),
  findTag: ({ tag }) => Promise.resolve({ tag, payable: true }),
  createRequestLink: () => Promise.resolve(REQUEST_LINK),
  shareRequestLink: () => ({ url: SHORT_REQUEST_LINK }),
  requestLink: memoryStore(undefined).readonly,
  fasterOffer: memoryStore({ loading: false }).readonly,
  requestFromContact: () => Promise.resolve(null),
  quoteWithdrawal: () => Promise.resolve({ valid: false }),
  withdrawNetworks: () => Promise.resolve([]),
  quoteWithdrawalArrival: () => Promise.resolve(null),
  quoteSavingsMove: () => Promise.reject(new Error("no Savings")),
  readScan: (tag) => Promise.resolve({ kind: "searchTag", tag }),
  // A claim's Session: no test here opens a link that reads it.
  claim: { session: {} as never, deps: {} as never },
  running: memoryStore<readonly OperationRecord[]>([]).readonly,
  seconds: memoryStore(0).readonly,
  feesTooHigh: memoryStore<QueryState<boolean>>({ status: "pending", refreshing: false }).readonly,
  bridged: bridged(),
  kept: KEPT,
  moved: memoryStore<KeptAccount | null>(null).readonly,
  moving: memoryStore(false).readonly,
  switching: memoryStore(false).readonly,
  adding: memoryStore(false).readonly,
  addRuns: memoryStore<boolean | undefined>(false).readonly,
  protection: () => Promise.resolve({}),
  queued: {
    dropped: memoryStore(undefined).readonly,
    hold: () => Promise.resolve(),
    forget: () => Promise.resolve(),
    asked: () => Promise.resolve(),
  },
  claimTag: () => Promise.resolve(),
  close: () => {},
  ...over,
})

/** The wallet's page, which reads only a link that decodes. */
const PAGE = {
  config: { network: "sandbox" },
  platform: { errors: { report: () => {} } },
} as never

const found = (held = account(), stale = false): FoundAccount => ({
  stale,
  tag: "ada",
  name: () => undefined,
  open: () => Promise.resolve(held),
  passkeys: () => Promise.resolve([]),
})

const booted = (over: Partial<BootedWallet> = {}): BootedWallet => ({
  store: "opfs",
  rollupAddress: ROLLUP,
  identity: "l1",
  page: PAGE,
  blockNumber: () => Promise.resolve(BLOCK),
  find: () => Promise.resolve(found()),
  findByPhoneKey: () => Promise.resolve(found()),
  reopen: () => Promise.resolve(found()),
  drawTag: () => Promise.resolve({ tag: DRAWN, grantToken: GRANT }),
  checkTag: () => Promise.resolve("available"),
  created: () => Promise.resolve(found()),
  phoneKeySlot: () => Promise.resolve(SLOT),
  sealSecondKey: () => Promise.reject(new Error("no phone key")),
  addNote: () => Promise.resolve(undefined),
  noteAdd: () => Promise.resolve(),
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
const NONE_SET: EnginePrefs = { hideBalances: false, biometricUnlock: true }
/** The facts as the page posts them. */
const posted = { protocol: 60, ...facts, prefs: NONE_SET } as const

/** The usage proxy of the tier the build reports to. */
const USAGE_URL = "https://usage.test/svc/usage"
/** What the iOS app answers the page. */
const RELEASE = { platform: "ios", version: "1.0.0", build: "202611271200" } as const

/** A page with no app to ask for a passkey, as in a plain browser. */
const BROWSER: Pick<
  EngineDeps,
  "ceremony" | "createPasskey" | "backupCeremony" | "createBackupPasskey"
> = {
  ceremony: undefined,
  createPasskey: (ceremony, name) =>
    createPasskey(ceremony, { rpId: "localhost", name, userAgent: "test" }),
  backupCeremony: () => undefined,
  createBackupPasskey: () => Promise.reject(new WalletError("invariant", "no backup passkey")),
}

/** The engine with its states as the app hears them. */
function running(
  boot: () => Promise<BootedWallet>,
  removeData: () => Promise<void> = () => Promise.resolve(),
  saved: EnginePrefs = NONE_SET,
  /** The phone's storage refuses every write. */
  unwritable = false,
  keeper?: AccountKeeper,
  creator: Partial<
    Pick<
      EngineDeps,
      | "ceremony"
      | "createPasskey"
      | "phoneKey"
      | "backupCeremony"
      | "createBackupPasskey"
      | "handed"
      | "multiPasskey"
    >
  > = BROWSER,
  over: Partial<EngineDeps> = {},
) {
  /** Each time the page kept the phone's settings, what it kept. */
  const written: EnginePrefs[] = []
  const pace = createPace()
  /** Each time the page told the app its work began, true, and that the last of it ended. */
  const holds: boolean[] = []
  const lifecycle = createLifecycle(pace, (held) => holds.push(held))
  const now = Date.now
  const payment = createPaymentStage(now)
  let reloads = 0
  /** Each batch of Store values the page posted to the app. */
  const stored: unknown[] = []
  /** Each body the page posted to the usage proxy, with its path. */
  const sent: { path: string; body: Record<string, unknown> }[] = []
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    sent.push({
      path: new URL(url).pathname,
      body: JSON.parse(String(init.body)) as Record<string, unknown>,
    })
    return Promise.resolve(new Response(null, { status: 201 }))
  })
  const kept = new Map<string, string>()
  const usage = pageUsage(USAGE_URL, RELEASE, {
    getItem: (key) => kept.get(key) ?? null,
    setItem: (key, value) => void kept.set(key, value),
  })
  const engine = createEngine({
    ...facts,
    boot,
    lifecycle,
    now,
    removeData,
    reload: () => void reloads++,
    postStores: (values) => stored.push(JSON.parse(values)),
    ...BROWSER,
    multiPasskey: true,
    ...creator,
    keeper,
    prefs: {
      read: () => saved,
      write: (prefs) => {
        if (unwritable) throw new Error("storage full")
        written.push(prefs)
      },
    },
    payment,
    usage,
    origin: "zkm-engine://app",
    ...over,
  })
  const states: EngineState[] = []
  const scope: { zkmEngine?: PageEntry } = {}
  const stop = serve(engine, scope, (state) => states.push(state))
  const settled = () => vi.waitFor(() => expect(states.at(-1)?.wallet).not.toBe("loading"))
  const request = async (method: string, params = "null") =>
    JSON.parse(await scope.zkmEngine!.request(method, params)) as unknown
  /** The value the page last posted for the subscription `id`. */
  const posted = (id: string) =>
    [...stored].reverse().find((batch) => id in (batch as object)) as
      | Record<string, unknown>
      | undefined
  const subscribe = (id: string, store: string) =>
    request("storeSubscribe", JSON.stringify({ id, store }))
  const balance = () => states.at(-1)?.account?.balance
  const hear = (event: AppEvent) => scope.zkmEngine!.lifecycle(event)
  return {
    engine,
    states,
    stop,
    settled,
    request,
    posted,
    subscribe,
    balance,
    hear,
    holds,
    reloads: () => reloads,
    written,
    payment,
    stored,
    usage,
    sent,
  }
}

let open: { engine: Engine; stop: () => void } | undefined
afterEach(() => {
  open?.stop()
  open?.engine.close()
  open = undefined
  vi.useRealTimers()
  vi.unstubAllGlobals()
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
      failure: { code: "config.invalid", report: expect.any(String) },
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
    expect(page.states.at(-1)?.failure).toEqual({
      code: "config.invalid",
      report: expect.any(String),
    })
  })

  it("boots again at once when the app asks after a failed boot, and not while one runs or once ready", async () => {
    vi.useFakeTimers()
    let tries = 0
    const boot = () =>
      ++tries === 1 ? Promise.reject(new WalletError("config.invalid")) : Promise.resolve(booted())
    const page = (open = running(boot))
    await vi.advanceTimersByTimeAsync(0)
    expect(page.states.at(-1)?.wallet).toBe("failed")
    expect(await page.request("retryBoot")).toEqual({ ok: true, value: null })
    await vi.advanceTimersByTimeAsync(0)
    expect(page.states.at(-1)?.wallet).toBe("ready")
    expect(tries).toBe(2)
    await page.request("retryBoot")
    await vi.advanceTimersByTimeAsync(0)
    expect(tries).toBe(2)
    expect(page.states.at(-1)?.wallet).toBe("ready")
  })

  it("tells the app the phone's settings, and keeps those the app changes", async () => {
    const page = (open = running(() => Promise.resolve(booted()), undefined, {
      hideBalances: true,
      biometricUnlock: false,
    }))
    await page.settled()
    expect(page.states.at(-1)?.prefs).toEqual({ hideBalances: true, biometricUnlock: false })
    expect(await page.request("savePrefs", JSON.stringify({ hideBalances: false }))).toEqual({
      ok: true,
      value: null,
    })
    expect(page.states.at(-1)?.prefs).toEqual({ hideBalances: false, biometricUnlock: false })
    expect(page.written).toEqual([{ hideBalances: false, biometricUnlock: false }])
  })

  it("keeps the settings the app changes while the phone cannot store them", async () => {
    const page = (open = running(() => Promise.resolve(booted()), undefined, undefined, true))
    await page.settled()
    expect(await page.request("savePrefs", JSON.stringify({ hideBalances: true }))).toEqual({
      ok: true,
      value: null,
    })
    expect(page.states.at(-1)?.prefs).toEqual({ ...NONE_SET, hideBalances: true })
    expect(page.written).toEqual([])
  })
})

describe("engine account", () => {
  it.each([
    [true, { ok: true, value: { second: "phoneKey" } }],
    [false, { ok: false, failure: { code: "invariant" } }],
  ])(
    "reads the account's keys only in a page with the multi-passkey flow (%s)",
    async (multiPasskey, reply) => {
      const held = account({ protection: () => Promise.resolve({ second: "phoneKey" as const }) })
      const page = (open = running(holding(held), undefined, undefined, undefined, undefined, {
        ...BROWSER,
        multiPasskey,
      }))
      await page.settled()
      await page.request("signIn", SIGN_IN)
      expect(await page.request("accountProtection")).toMatchObject(reply)
    },
  )

  it.each([
    ["keyAdd", { action: "start" }],
    ["keyAddCreate", { key: "phoneKey" }],
    ["keyAddSign", { step: "approve" }],
    ["storeSubscribe", { id: "k", store: "keyAdd" }],
  ])("refuses %s in a page without the multi-passkey flow", async (method, params) => {
    const page = (open = running(holding(account()), undefined, undefined, undefined, undefined, {
      ...BROWSER,
      multiPasskey: false,
    }))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    expect(await page.request(method, JSON.stringify(params))).toMatchObject({
      ok: false,
      failure: { code: "invariant" },
    })
  })

  describe("a phone key's log-in", () => {
    const ASK: PhoneKeySignIn = {
      tag: "ada",
      credentialId: "id",
      phoneKey: { credentialId: "phone", pubkey: "ef".repeat(64), secret: "12".repeat(32) },
    }
    const held = () => account({ tag: "ada", phoneKeySlot: SLOT })

    it("opens the account the phone key finds, and names its phone key's slot", async () => {
      const asked: PhoneKeySignIn[] = []
      const boot = () =>
        Promise.resolve(
          booted({ findByPhoneKey: (ask) => (asked.push(ask), Promise.resolve(found(held()))) }),
        )
      const page = (open = running(boot))
      await page.settled()
      expect(await page.request("phoneKeySignIn", JSON.stringify(ASK))).toEqual({
        ok: true,
        value: { address: ADDRESS, tag: "ada", phoneKeySlot: SLOT },
      })
      expect(asked).toEqual([ASK])
    })

    it("names the slot to a passkey's sign-in too", async () => {
      const page = (open = running(holding(held())))
      await page.settled()
      expect(await page.request("signIn", SIGN_IN)).toEqual({
        ok: true,
        value: { address: ADDRESS, tag: "ada", phoneKeySlot: SLOT },
      })
    })

    it("names no slot, and opens nothing with a phone key, in a page without the multi-passkey flow", async () => {
      const page = (open = running(holding(held()), undefined, undefined, undefined, undefined, {
        ...BROWSER,
        multiPasskey: false,
      }))
      await page.settled()
      expect(await page.request("phoneKeySignIn", JSON.stringify(ASK))).toMatchObject({
        ok: false,
        failure: { code: "invariant" },
      })
      expect(await page.request("signIn", SIGN_IN)).toEqual({
        ok: true,
        value: { address: ADDRESS, tag: "ada" },
      })
    })

    it("opens nothing with a phone key while Unlock with Face ID is off", async () => {
      const findByPhoneKey = vi.fn(() => Promise.resolve(found(held())))
      const off = { ...NONE_SET, biometricUnlock: false }
      const boot = () => Promise.resolve(booted({ findByPhoneKey }))
      const page = (open = running(boot, undefined, off))
      await page.settled()
      expect(await page.request("phoneKeySignIn", JSON.stringify(ASK))).toMatchObject({
        ok: false,
        failure: { code: "account.unlockFailed" },
      })
      expect(findByPhoneKey).not.toHaveBeenCalled()
    })

    it.each([
      ["no secret", { ...ASK, phoneKey: { ...ASK.phoneKey, secret: "" } }],
      ["a short key", { ...ASK, phoneKey: { ...ASK.phoneKey, pubkey: "ef".repeat(32) } }],
      ["no tag", { ...ASK, tag: "" }],
    ])("opens nothing for a log-in with %s", async (_, ask) => {
      const findByPhoneKey = vi.fn(() => Promise.resolve(found(held())))
      const page = (open = running(() => Promise.resolve(booted({ findByPhoneKey }))))
      await page.settled()
      expect(await page.request("phoneKeySignIn", JSON.stringify(ask))).toMatchObject({
        ok: false,
        failure: { code: "invariant" },
      })
      expect(findByPhoneKey).not.toHaveBeenCalled()
    })
  })

  describe("a later add's phone key", () => {
    const PHONE = { credentialId: "phone", pubkey: "ef".repeat(64) }
    /** The app's phone keys, as `slots` holds them, with a prompt the person closes. */
    const phoneKeys = (slots: Record<string, Awaited<ReturnType<PhoneKeyHost["state"]>>>) => ({
      forget: vi.fn(() => Promise.resolve()),
      state: (slot: string) => Promise.resolve(slots[slot] ?? { state: "none" as const }),
      make: vi.fn((_slot: string) => Promise.resolve(undefined)),
      sign: () => Promise.resolve(undefined),
    })
    /** Has the add of the account whose slot is `SLOT`, and which lists `passkeys`, ask for one. */
    const asking = async (host: PhoneKeyHost, passkeys = KEPT.passkeys) => {
      const held = account({
        kept: { ...KEPT, passkeys },
        phone: { host, slot: SLOT },
        claim: { session: sessionOf().session, deps: {} as never },
      })
      const page = (open = running(holding(held)))
      await page.settled()
      await page.request("signIn", SIGN_IN)
      await page.request("keyAddCreate", JSON.stringify({ key: "phoneKey" }))
    }

    it("is made in the account's own slot while another account's key sits on the phone", async () => {
      const host = phoneKeys({ ["cd".repeat(16)]: { state: "ready", ...PHONE } })
      await asking(host)
      expect(host.make).toHaveBeenCalledExactlyOnceWith(SLOT)
    })

    it("is not made while the account's own key signs", async () => {
      const host = phoneKeys({ [SLOT]: { state: "ready", ...PHONE } })
      await asking(host, [...KEPT.passkeys, PHONE.pubkey])
      expect(host.make).not.toHaveBeenCalled()
    })

    it("takes the place of the account's key a Face ID change stopped", async () => {
      const host = phoneKeys({ [SLOT]: { state: "invalidated", ...PHONE } })
      await asking(host, [...KEPT.passkeys, PHONE.pubkey])
      expect(host.make).toHaveBeenCalledExactlyOnceWith(SLOT)
    })
  })

  it("shows the account and its balance, and bridges the activity and contacts its Session read", async () => {
    vi.useFakeTimers()
    const figure = memoryStore<EngineBalance | undefined>(undefined)
    const page = (open = running(holding(account({ tag: "ada", balance: figure.readonly }))))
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
    })
    await page.subscribe("a", "activity")
    await page.subscribe("c", "contacts")
    await vi.advanceTimersByTimeAsync(0)
    expect([page.posted("a")?.a, page.posted("c")?.c]).toEqual([NOTHING_YET, NOBODY])
    figure.set({ ...DAI, complete: false })
    expect(page.balance()).toEqual({ ...DAI, complete: false })
  })

  /** The sign-up passkey and a backup, as a tag's read names them. */
  const PASSKEYS = [
    { credentialId: "c2lnbi11cA" },
    { credentialId: "YmFja3Vw", backup: true },
  ] as const
  const ada = { address: ADDRESS, tag: "ada" }
  /** A wallet whose sign-in and reopen open @ada, and whose read of its passkeys is `passkeys`. */
  const reading = (passkeys?: FoundAccount["passkeys"]) => () => {
    const opens = () =>
      Promise.resolve({ ...found(account({ tag: "ada" })), ...(passkeys && { passkeys }) })
    return Promise.resolve(booted({ find: opens, reopen: opens }))
  }

  it("hands the app the account's passkeys with the sign-in's reply", async () => {
    const asked: string[] = []
    const passkeys = (tag: string) => (asked.push(tag), Promise.resolve(PASSKEYS))
    const page = (open = running(reading(passkeys)))
    expect(await page.request("signIn", SIGN_IN)).toEqual({
      ok: true,
      value: { ...ada, passkeys: PASSKEYS },
    })
    expect(asked).toEqual(["ada"])
  })

  it("hands the app the account's passkeys with a reopen's reply", async () => {
    const passkeys = () => Promise.resolve(PASSKEYS)
    const page = (open = running(reading(passkeys)))
    expect(await page.request("reopen", REOPEN)).toEqual({
      ok: true,
      value: { ...ada, passkeys: PASSKEYS },
    })
  })

  it("opens the account without its passkeys when the page can't read them", async () => {
    const passkeys = () => Promise.reject(new WalletError("unknown"))
    const page = (open = running(reading(passkeys)))
    expect(await page.request("signIn", SIGN_IN)).toEqual({ ok: true, value: ada })
  })

  it("answers without the passkeys once their read outlasts the account's opening by 2 seconds", async () => {
    vi.useFakeTimers()
    const passkeys = () => new Promise<never>(() => {})
    const page = (open = running(reading(passkeys)))
    let reply: unknown
    void page.request("signIn", SIGN_IN).then((answered) => (reply = answered))
    await vi.advanceTimersByTimeAsync(1_900)
    expect(reply).toBeUndefined()
    // The account shows with the reply, so the phone knows its passkey before anything signs.
    expect(page.states.at(-1)?.account).toBeUndefined()
    await vi.advanceTimersByTimeAsync(100)
    expect(reply).toEqual({ ok: true, value: ada })
    expect(page.states.at(-1)?.account?.address).toBe(ada.address)
  })

  it("leaves out a list with no passkey", async () => {
    const page = (open = running(reading()))
    expect(await page.request("signIn", SIGN_IN)).toEqual({ ok: true, value: ada })
  })

  /** Each step a sign-in posted, once per step. */
  const stepsOf = (states: EngineState[]) =>
    states
      .flatMap((state) => (state.signIn ? [state.signIn.step] : []))
      .filter((step, i, steps) => step !== steps[i - 1])

  it("posts the request link Receive shows, and its short link's publish as it moves", async () => {
    const shown = memoryStore<RequestLinkShare | undefined>(undefined)
    const page = (open = running(holding(account({ requestLink: shown.readonly }))))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    expect(await page.subscribe("r", "requestLink")).toEqual({ ok: true, value: null })
    const share = { id: REQUEST_LINK.id, url: SHORT_REQUEST_LINK, qrUrl: REQUEST_LINK.url }
    shown.set({ ...share, status: "publishing" })
    await vi.waitFor(() => expect(page.posted("r")?.r).toEqual({ ...share, status: "publishing" }))
    shown.set({ ...share, qrUrl: SHORT_REQUEST_LINK, status: "ready" })
    await vi.waitFor(() =>
      expect(page.posted("r")?.r).toEqual({ ...share, qrUrl: SHORT_REQUEST_LINK, status: "ready" }),
    )
  })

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
            passkeys: () => Promise.resolve([]),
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
      Promise.resolve(booted({ find: () => Promise.reject(new WalletError("passkey.noWallet")) })),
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

  it("sends a passkey whose account hasn't upgraded to the web wallet, as no fault to report", async () => {
    const notUpgraded = new WalletError(
      "identity.unverified",
      "the account is on rollup 4248422647",
      {
        data: { webWallet: "https://wallet.zk.test", rollupVersion: "4248422647" },
      },
    )
    const page = (open = running(() =>
      Promise.resolve(booted({ find: () => Promise.reject(notUpgraded) })),
    ))
    await page.settled()
    expect(await page.request("signIn", SIGN_IN)).toEqual({
      ok: false,
      failure: {
        code: "identity.unverified",
        detail: expect.any(String),
        notUpgraded: { webWallet: "https://wallet.zk.test" },
      },
    })
  })

  it("lets a refused sign-in try again, and opens one account for the page's life", async () => {
    const answers = [
      () => Promise.reject(new WalletError("passkey.noWallet")),
      () => Promise.resolve(found()),
    ]
    const page = (open = running(() => Promise.resolve(booted({ find: () => answers.shift()!() }))))
    await page.settled()
    expect(await page.request("signIn", SIGN_IN)).toEqual({
      ok: false,
      failure: {
        code: "passkey.noWallet",
        refusal: { name: "passkey.noWallet", message: expect.any(String) },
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

describe("engine kept account", () => {
  /** The app's keeper, with what the page asked of it in order. `refuse` names asks that reject. */
  const keeping = (refuse: { keep?: boolean; forget?: boolean; handOff?: boolean } = {}) => {
    const asked: unknown[] = []
    const keeper: AccountKeeper = {
      keep: async (account) => {
        asked.push(["keep", account])
        if (refuse.keep) throw new Error("the phone has no screen lock")
      },
      forget: async () => {
        asked.push("forget")
        if (refuse.forget) throw new Error("the Keychain refused")
      },
      handOff: async (account) => {
        asked.push(["handOff", account])
        if (refuse.handOff) throw new Error("the app took nothing")
      },
      handed: async () => undefined,
    }
    return { keeper, asked }
  }
  const signedIn = { ok: true, value: { address: ADDRESS, tag: "ada" } }

  it("keeps the account a passkey opened, so a launch can open it without the passkey", async () => {
    const { keeper, asked } = keeping()
    const page = (open = running(
      holding(account({ tag: "ada" })),
      undefined,
      NONE_SET,
      false,
      keeper,
    ))
    await page.settled()
    expect(await page.request("signIn", SIGN_IN)).toEqual(signedIn)
    expect(asked).toEqual([["keep", KEPT]])
  })

  it("opens the account a phone with no screen lock could not keep", async () => {
    const { keeper, asked } = keeping({ keep: true })
    const page = (open = running(
      holding(account({ tag: "ada" })),
      undefined,
      NONE_SET,
      false,
      keeper,
    ))
    await page.settled()
    expect(await page.request("signIn", SIGN_IN)).toEqual(signedIn)
    expect(asked).toEqual([["keep", KEPT]])
    expect(page.states.at(-1)?.account).toMatchObject({ address: ADDRESS })
  })

  it("keeps no key while the person turned off Face ID, and forgets one kept", async () => {
    const { keeper, asked } = keeping()
    const asks = { ...NONE_SET, biometricUnlock: false }
    const page = (open = running(holding(account({ tag: "ada" })), undefined, asks, false, keeper))
    await page.settled()
    expect(await page.request("signIn", SIGN_IN)).toEqual(signedIn)
    expect(asked).toEqual(["forget"])
  })

  it("forgets the key when the person turns off Face ID, and keeps it again when they turn it on", async () => {
    const { keeper, asked } = keeping()
    const page = (open = running(
      holding(account({ tag: "ada" })),
      undefined,
      NONE_SET,
      false,
      keeper,
    ))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    await page.request("savePrefs", JSON.stringify({ biometricUnlock: false }))
    await page.request("savePrefs", JSON.stringify({ hideBalances: true }))
    await page.request("savePrefs", JSON.stringify({ biometricUnlock: true }))
    expect(asked).toEqual([["keep", KEPT], "forget", ["keep", KEPT]])
  })

  it.each([
    {
      name: "keeps and hands over",
      biometricUnlock: true,
      kept: [
        ["keep", KEPT],
        ["keep", MOVED],
        ["handOff", MOVED],
      ],
    },
    {
      name: "hands over with Face ID off",
      biometricUnlock: false,
      kept: ["forget", "forget", ["handOff", MOVED]],
    },
    {
      name: "hands over when the phone keeps none",
      biometricUnlock: true,
      refuse: { keep: true },
      kept: [
        ["keep", KEPT],
        ["keep", MOVED],
        ["handOff", MOVED],
      ],
    },
  ])(
    "$name the key set's account a key's add moved to, and opens the page again on it once",
    async ({ biometricUnlock, kept, refuse }) => {
      const { keeper, asked } = keeping(refuse)
      const moved = memoryStore<KeptAccount | null>(null)
      const asks = { ...NONE_SET, biometricUnlock }
      const opened = account({ tag: "ada", moved: moved.readonly })
      const page = (open = running(holding(opened), undefined, asks, false, keeper))
      await page.settled()
      await page.request("signIn", SIGN_IN)
      expect(page.reloads()).toBe(0)
      moved.set(MOVED)
      moved.set({ ...MOVED })
      await vi.waitFor(() => expect(page.reloads()).toBe(1))
      expect(asked).toEqual(kept)
    },
  )

  it("stays on the account when the app takes none of the key set's account", async () => {
    const { keeper, asked } = keeping({ handOff: true })
    const moved = memoryStore<KeptAccount | null>(null)
    const opened = account({ tag: "ada", moved: moved.readonly })
    const page = (open = running(holding(opened), undefined, NONE_SET, false, keeper))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    moved.set(MOVED)
    await vi.waitFor(() => expect(asked).toContainEqual(["handOff", MOVED]))
    await new Promise((settle) => setTimeout(settle))
    expect(page.reloads()).toBe(0)
    expect(page.states.at(-1)?.account).toMatchObject({ tag: "ada" })
  })

  it("hands nothing over when the account signs out before the switch's reload", async () => {
    const { keeper, asked } = keeping()
    let kept!: () => void
    const slow: AccountKeeper = {
      ...keeper,
      keep: (account) =>
        account === MOVED ? new Promise((done) => (kept = done)) : keeper.keep(account),
    }
    const moved = memoryStore<KeptAccount | null>(null)
    const opened = account({ tag: "ada", moved: moved.readonly })
    const page = (open = running(holding(opened), undefined, NONE_SET, false, slow))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    moved.set(MOVED)
    expect(await page.request("signOut")).toEqual({ ok: true, value: null })
    kept()
    await new Promise((settle) => setTimeout(settle))
    expect(asked).not.toContainEqual(["handOff", MOVED])
    expect(page.reloads()).toBe(1)
  })

  it("opens the account the last page handed over, once and without asking, with Face ID off", async () => {
    const { keeper, asked } = keeping()
    const reopened: KeptAccount[] = []
    const reopen = (kept: KeptAccount) => (
      reopened.push(kept), Promise.resolve(found(account({ tag: "ada" })))
    )
    const asks = { ...NONE_SET, biometricUnlock: false }
    const page = (open = running(
      () => Promise.resolve(booted({ reopen })),
      undefined,
      asks,
      false,
      keeper,
      { ...BROWSER, handed: MOVED },
    ))
    expect(page.states[0]?.signIn).toMatchObject({ kept: true })
    await vi.waitFor(() => expect(page.states.at(-1)?.account).toMatchObject({ tag: "ada" }))
    expect(reopened).toEqual([MOVED])
    expect(page.states.every((state) => !state.signIn || state.signIn.kept)).toBe(true)
    expect(asked).toEqual(["forget"])
    expect(await page.request("signIn", SIGN_IN)).toMatchObject({
      ok: false,
      failure: { code: "invariant" },
    })
  })

  it("follows no key set's account in a page built without the multi-passkey flow", async () => {
    const { keeper, asked } = keeping()
    const moved = memoryStore<KeptAccount | null>(null)
    const opened = account({ tag: "ada", moved: moved.readonly })
    const asks = { ...NONE_SET, biometricUnlock: true }
    const page = (open = running(holding(opened), undefined, asks, false, keeper, {
      ...BROWSER,
      multiPasskey: false,
    }))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    moved.set(MOVED)
    await page.settled()
    expect(page.reloads()).toBe(0)
    expect(asked).toEqual([["keep", KEPT]])
  })

  it("keeps nothing when Face ID is turned on with no account open", async () => {
    const { keeper, asked } = keeping()
    const asks = { ...NONE_SET, biometricUnlock: false }
    const page = (open = running(() => Promise.resolve(booted()), undefined, asks, false, keeper))
    await page.settled()
    await page.request("savePrefs", JSON.stringify({ biometricUnlock: true }))
    expect(asked).toEqual([])
  })

  it("opens the kept account without a passkey, from the boot straight to opening", async () => {
    vi.useFakeTimers()
    let boot!: (wallet: BootedWallet) => void
    const reopened: KeptAccount[] = []
    const page = (open = running(() => new Promise((resolve) => (boot = resolve))))
    const reply = page.request("reopen", REOPEN)
    await vi.advanceTimersByTimeAsync(0)
    expect(page.states.at(-1)?.signIn?.step).toBe("waiting")
    const ada = found(account({ tag: "ada" }))
    boot(booted({ reopen: (kept) => (reopened.push(kept), Promise.resolve(ada)) }))
    expect(await reply).toEqual(signedIn)
    expect(reopened).toEqual([KEPT])
    const steps = page.states.flatMap((state) => (state.signIn ? [state.signIn.step] : []))
    expect([...new Set(steps)]).toEqual(["waiting", "opening"])
    expect(page.states.every((state) => !state.signIn || state.signIn.kept)).toBe(true)
    expect(page.states.at(-1)?.account).toMatchObject({ address: ADDRESS, tag: "ada" })
  })

  it("accepts a kept account marked a backup and hands the mark to reopen", async () => {
    const reopened: KeptAccount[] = []
    const reopen = (kept: KeptAccount) => (reopened.push(kept), Promise.resolve(found()))
    const page = (open = running(() => Promise.resolve(booted({ reopen }))))
    await page.settled()
    const kept: KeptAccount = { ...KEPT, backup: true }
    expect(await page.request("reopen", JSON.stringify(kept))).toMatchObject({ ok: true })
    expect(reopened).toEqual([kept])
  })

  it("opens one account for the page's life, kept or not", async () => {
    const page = (open = running(() => Promise.resolve(booted())))
    await page.settled()
    expect(await page.request("reopen", REOPEN)).toMatchObject({ ok: true })
    expect(await page.request("signIn", SIGN_IN)).toMatchObject({
      ok: false,
      failure: { code: "invariant" },
    })
    expect(await page.request("reopen", REOPEN)).toMatchObject({
      ok: false,
      failure: { code: "invariant" },
    })
  })

  it.each([
    { name: "one that derives another account", params: REOPEN, refused: true },
    {
      name: "one this page cannot read",
      params: JSON.stringify({ ...KEPT, version: 2 }),
      refused: false,
    },
    {
      name: "one with no master key",
      params: JSON.stringify({ ...KEPT, msk: "0x" }),
      refused: false,
    },
    {
      name: "one whose backup mark is not true",
      params: JSON.stringify({ ...KEPT, backup: "yes" }),
      refused: false,
    },
    { name: "nothing", params: "null", refused: false },
  ])("deletes a kept key that opens no account here: $name", async ({ params, refused }) => {
    const { keeper, asked } = keeping()
    const reopen = refused
      ? () => Promise.reject(new WalletError("account.unlockFailed", "another account"))
      : () => Promise.resolve(found())
    const page = (open = running(
      () => Promise.resolve(booted({ reopen })),
      undefined,
      NONE_SET,
      false,
      keeper,
    ))
    await page.settled()
    expect(await page.request("reopen", params)).toMatchObject({
      ok: false,
      failure: { code: "account.unlockFailed" },
    })
    expect(asked).toEqual(["forget"])
    expect(page.states.at(-1)?.signIn).toBeUndefined()
    // The way in stays open to the passkey.
    expect(await page.request("signIn", SIGN_IN)).toMatchObject({ ok: true })
  })

  it("opens no kept key while the person turned off Face ID, and forgets it", async () => {
    const { keeper, asked } = keeping()
    const reopened: KeptAccount[] = []
    const asks = { ...NONE_SET, biometricUnlock: false }
    const page = (open = running(
      () =>
        Promise.resolve(
          booted({ reopen: (kept) => (reopened.push(kept), Promise.resolve(found())) }),
        ),
      undefined,
      asks,
      false,
      keeper,
    ))
    await page.settled()
    expect(await page.request("reopen", REOPEN)).toMatchObject({
      ok: false,
      failure: { code: "account.unlockFailed" },
    })
    expect(reopened).toEqual([])
    expect(asked).toEqual(["forget"])
    expect(await page.request("signIn", SIGN_IN)).toMatchObject({ ok: true })
  })

  it("keeps the key after a reopen that failed another way, for the next launch", async () => {
    const { keeper, asked } = keeping()
    const reopen = () => Promise.reject(new WalletError("unknown", "the manifest did not load"))
    const page = (open = running(
      () => Promise.resolve(booted({ reopen })),
      undefined,
      NONE_SET,
      false,
      keeper,
    ))
    await page.settled()
    expect(await page.request("reopen", REOPEN)).toMatchObject({
      ok: false,
      failure: { code: "unknown" },
    })
    expect(asked).toEqual([])
  })

  it("empties a PXE that holds another account before it opens the kept one", async () => {
    let data = "another account's"
    const boots = [
      () => Promise.resolve(booted({ reopen: () => Promise.resolve(found(account(), true)) })),
      () =>
        Promise.resolve(booted({ reopen: () => Promise.resolve(found(account({ tag: "ada" }))) })),
    ]
    const page = (open = running(
      () => boots.shift()!(),
      async () => void (data = "none"),
    ))
    await page.settled()
    expect(await page.request("reopen", REOPEN)).toEqual(signedIn)
    expect(data).toBe("none")
  })

  it("a sign-out forgets the kept key before it deletes the data", async () => {
    const { keeper, asked } = keeping()
    const removeData = async () => void asked.push("removeData")
    const page = (open = running(
      () => Promise.resolve(booted()),
      removeData,
      NONE_SET,
      false,
      keeper,
    ))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    expect(await page.request("signOut")).toEqual({ ok: true, value: null })
    expect(asked).toEqual([["keep", KEPT], "forget", "removeData"])
    expect(page.reloads()).toBe(1)
  })

  it("a sign-out deletes the data even when the key stayed, and says it failed", async () => {
    const { keeper, asked } = keeping({ forget: true })
    const removeData = async () => void asked.push("removeData")
    const page = (open = running(
      () => Promise.resolve(booted()),
      removeData,
      NONE_SET,
      false,
      keeper,
    ))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    expect(await page.request("signOut")).toMatchObject({ ok: false })
    expect(asked).toEqual([["keep", KEPT], "forget", "removeData"])
    expect(page.reloads()).toBe(1)
  })

  it("a sign-out keeps the data while a key's add runs, for the account's next sign-in to go on with", async () => {
    const { keeper, asked } = keeping()
    const removeData = async () => void asked.push("removeData")
    const adding = memoryStore(true)
    const page = (open = running(
      holding(account({ adding: adding.readonly, close: () => adding.set(false) })),
      removeData,
      NONE_SET,
      false,
      keeper,
    ))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    expect(await page.request("signOut")).toEqual({ ok: true, value: null })
    expect(asked).toEqual([["keep", KEPT], "forget"])
    expect(page.reloads()).toBe(1)
  })

  it("notes outside the account whether a key's add runs on it", async () => {
    const noted: (string | undefined)[] = []
    const runs = memoryStore<boolean | undefined>(undefined)
    const held = account({ tag: "ada", addRuns: runs.readonly })
    const noteAdd = async (tag: string | undefined) => void noted.push(tag)
    const find = () => Promise.resolve(found(held))
    const page = (open = running(() => Promise.resolve(booted({ find, noteAdd }))))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    expect(noted).toEqual([])

    runs.set(true)
    await vi.waitFor(() => expect(page.states.at(-1)?.addRunsOn).toBe("ada"))
    runs.set(false)
    await vi.waitFor(() => expect(page.states.at(-1)).not.toHaveProperty("addRunsOn"))
    expect(noted).toEqual(["ada", undefined])
  })

  it("waits for the page's note of a running add before Remove deletes anything", async () => {
    const removed: true[] = []
    let note!: (tag: string) => void
    const addNote = () => new Promise<string | undefined>((read) => (note = read))
    const page = (open = running(
      () => Promise.resolve(booted({ addNote })),
      async () => void removed.push(true),
    ))
    await page.settled()
    const reply = page.request("signOut")
    note("ada")
    expect(await reply).toMatchObject({
      ok: false,
      failure: { code: "backupPasskey.attemptPending" },
    })
    expect(removed).toEqual([])
  })

  it("refuses Remove and another account's sign-in while a key's add runs on this phone", async () => {
    const { keeper, asked } = keeping()
    const removeData = async () => void asked.push("removeData")
    const addNote = () => Promise.resolve("ada")
    const find = () => Promise.resolve(found(account({ tag: "bob" }), true))
    const wallet = () => Promise.resolve(booted({ addNote, find }))
    const page = (open = running(wallet, removeData, NONE_SET, false, keeper))
    await vi.waitFor(() => expect(page.states.at(-1)?.addRunsOn).toBe("ada"))
    const refused = { ok: false, failure: { code: "backupPasskey.attemptPending" } }
    expect(await page.request("signOut")).toMatchObject(refused)
    expect(await page.request("signIn", SIGN_IN)).toMatchObject(refused)
    expect(asked).toEqual([])
    expect(page.reloads()).toBe(0)
  })

  it("reads and writes no note of a key's add in a page built without the multi-passkey flow", async () => {
    const { keeper, asked } = keeping()
    const removeData = async () => void asked.push("removeData")
    const notes: unknown[] = []
    const addNote = async () => (notes.push("read"), "ada")
    const noteAdd = async (tag: string | undefined) => void notes.push(tag)
    const held = account({ tag: "bob", addRuns: memoryStore<boolean | undefined>(true).readonly })
    // Another account's data is on the phone, which the sign-in deletes first.
    let finds = 0
    const find = () => Promise.resolve(found(held, finds++ === 0))
    const page = (open = running(
      () => Promise.resolve(booted({ addNote, noteAdd, find })),
      removeData,
      NONE_SET,
      false,
      keeper,
      { ...BROWSER, multiPasskey: false },
    ))
    await page.settled()
    expect(await page.request("signIn", SIGN_IN)).toMatchObject({ ok: true })
    expect(await page.request("signOut")).toEqual({ ok: true, value: null })
    expect(notes).toEqual([])
    expect(page.states.some((state) => "addRunsOn" in state)).toBe(false)
    expect(asked).toEqual(["removeData", ["keep", KEPT], "forget", "removeData"])
  })

  it("Remove deletes the data at once while the wallet can't boot, in a page built without the multi-passkey flow", async () => {
    const { keeper, asked } = keeping()
    const removeData = async () => void asked.push("removeData")
    const page = (open = running(
      () => Promise.reject(new WalletError("config.invalid")),
      removeData,
      NONE_SET,
      false,
      keeper,
      { ...BROWSER, multiPasskey: false },
    ))
    await page.settled()
    expect(await page.request("signOut")).toEqual({ ok: true, value: null })
    expect(asked).toEqual(["forget", "removeData"])
    expect(page.reloads()).toBe(1)
  })

  it("a sign-out deletes the data whatever a key's add says, in a page built without the multi-passkey flow", async () => {
    const { keeper, asked } = keeping()
    const removeData = async () => void asked.push("removeData")
    const page = (open = running(
      holding(account({ adding: memoryStore(true).readonly })),
      removeData,
      NONE_SET,
      false,
      keeper,
      { ...BROWSER, multiPasskey: false },
    ))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    expect(await page.request("signOut")).toEqual({ ok: true, value: null })
    expect(asked).toEqual([["keep", KEPT], "forget", "removeData"])
    expect(page.reloads()).toBe(1)
  })
})

describe("engine sign-in of a new account whose @tag still registers", () => {
  /** The app's keeper. `refuse` is a phone that keeps no key: no Face ID set up, or Face ID refused. */
  const keeping = (refuse = false) => {
    const asked: unknown[] = []
    const keeper: AccountKeeper = {
      keep: async (account) => {
        asked.push(["keep", account])
        if (refuse) throw new Error("no Face ID is set up")
      },
      forget: async () => void asked.push("forget"),
      handOff: async (account) => void asked.push(["handOff", account]),
      handed: async () => undefined,
    }
    return { keeper, asked }
  }

  /**
   * A phone whose page holds the account a sign-up made, or holds nothing, on an Ethereum that
   * names no account yet: the app's own sign-in runs over it.
   */
  const phone = async (holds = true) => {
    const key = passkey({ handle: handleNaming(DRAWN) })
    const made = await accountOf(key)
    const held = holds ? [made.l2Address] : []
    const boot =
      (over: Partial<BootedWallet> = {}) =>
      () =>
        Promise.resolve(
          booted({
            find: async (assertion) => {
              const found = await signIn(chain(undefined, held), assertion)
              return {
                stale: false,
                ...(found.tag && { tag: found.tag }),
                name: found.name,
                open: async (tag) =>
                  account({
                    address: found.address,
                    tag,
                    kept: { ...KEPT, address: found.address, tag },
                  }),
                passkeys: () => Promise.resolve([]),
              }
            },
            ...over,
          }),
        )
    return { boot, made, signIn: JSON.stringify(key.assert()) }
  }
  const opened = (address: string) => ({ ok: true, value: { address, tag: DRAWN } })

  it("opens it with the passkey on a launch that has no Face ID copy", async () => {
    const { boot, made, signIn } = await phone()
    const { keeper } = keeping(true)
    const page = (open = running(boot(), undefined, NONE_SET, false, keeper))
    await page.settled()
    expect(await page.request("signIn", signIn)).toEqual(opened(made.l2Address))
    expect(page.states.at(-1)?.account).toMatchObject({ address: made.l2Address, tag: DRAWN })
  })

  it("opens it with the passkey once a new face or finger cost the copy, and keeps a new one", async () => {
    const { boot, made, signIn } = await phone()
    const { keeper, asked } = keeping()
    // The record the phone still hands over no longer opens: the page refuses and forgets it.
    const refused = () =>
      Promise.reject(
        new WalletError("account.unlockFailed", "the kept key derives another account"),
      )
    const page = (open = running(boot({ reopen: refused }), undefined, NONE_SET, false, keeper))
    await page.settled()
    expect(await page.request("reopen", REOPEN)).toMatchObject({
      ok: false,
      failure: { code: "account.unlockFailed" },
    })
    expect(await page.request("signIn", signIn)).toEqual(opened(made.l2Address))
    expect(asked).toEqual(["forget", ["keep", { ...KEPT, address: made.l2Address, tag: DRAWN }]])
  })

  it("opens it with the passkey at each relaunch of a phone without biometrics", async () => {
    const { boot, made, signIn } = await phone()
    for (let launch = 0; launch < 2; launch++) {
      const { keeper } = keeping(true)
      const page = (open = running(boot(), undefined, NONE_SET, false, keeper))
      await page.settled()
      expect(await page.request("signIn", signIn)).toEqual(opened(made.l2Address))
      page.stop()
      page.engine.close()
    }
    open = undefined
  })

  it("opens it with the passkey at the launch after the person turned off Face ID", async () => {
    const { boot, made, signIn } = await phone()
    const { keeper, asked } = keeping()
    const before = running(boot(), undefined, NONE_SET, false, keeper)
    await before.settled()
    expect(await before.request("signIn", signIn)).toEqual(opened(made.l2Address))
    await before.request("savePrefs", JSON.stringify({ biometricUnlock: false }))
    before.stop()
    before.engine.close()
    const off = { ...NONE_SET, biometricUnlock: false }
    const page = (open = running(boot(), undefined, off, false, keeper))
    await page.settled()
    expect(await page.request("signIn", signIn)).toEqual(opened(made.l2Address))
    expect(page.states.at(-1)?.account).toMatchObject({ address: made.l2Address, tag: DRAWN })
    expect(asked).toEqual([
      ["keep", { ...KEPT, address: made.l2Address, tag: DRAWN }],
      "forget",
      "forget",
    ])
  })

  it("refuses the passkey of a new account this phone doesn't hold", async () => {
    const { boot, signIn } = await phone(false)
    const page = (open = running(boot()))
    await page.settled()
    expect(await page.request("signIn", signIn)).toMatchObject({ ok: false })
    expect(page.states.at(-1)?.account).toBeUndefined()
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
    passkeys: () => Promise.resolve([]),
  })

  /** What the account pays with under `tag`, over a token that exists only here. */
  const payingAs = (tag: string) =>
    openPayments({
      account: { getAddress: () => AztecAddress.fromStringUnsafe(ADDRESS) },
      token: {
        fetchTokenInformation: () =>
          Promise.resolve({ address: TOKEN, name: "Dai", symbol: "DAI", decimals: 18 }),
      },
      requests: {
        add: () => Promise.resolve(),
        cancel: () => Promise.resolve(),
      } as unknown as PaymentsDeps["requests"],
      resolveTag: () => Promise.resolve({ status: "notFound" }),
      tag,
      networkId: ROLLUP,
      linkOrigin: "https://wallet.test",
      askContact: () => Promise.resolve(),
      // The deployment states no link locator: a hand-out shares the link itself.
      shortLink: ({ url }) => ({
        view: memoryStore({ url, qrUrl: url, status: "idle" as const }).readonly,
        publish: () => {},
      }),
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

describe("engine sign-up", () => {
  /** The app's passkey sheet, which makes `made`'s next answer for each name it is asked. */
  const sheet = (names: string[], made: (() => Promise<PasskeyCreation>)[] = []) => ({
    ceremony: {} as PasskeyCeremony,
    createPasskey: (_ceremony: PasskeyCeremony, name: string) => {
      names.push(name)
      return made.shift()?.() ?? Promise.resolve(CREATION)
    },
  })
  /** Each step a sign-up posted, once per step. */
  const stepsOf = (states: EngineState[]) =>
    states
      .flatMap((state) => (state.signUp ? [state.signUp.step] : []))
      .filter((step, i, steps) => step !== steps[i - 1])
  const closed = () => Promise.reject(new WalletError("aborted", "the sheet closed"))

  it("makes no passkey while a key's add runs on this phone", async () => {
    const names: string[] = []
    const addNote = () => Promise.resolve("ada")
    const page = (open = running(
      () => Promise.resolve(booted({ addNote })),
      undefined,
      undefined,
      undefined,
      undefined,
      sheet(names),
    ))
    await page.settled()
    await vi.waitFor(() => expect(page.states.at(-1)?.addRunsOn).toBe("ada"))
    expect(await page.request("signUp")).toMatchObject({
      ok: false,
      failure: { code: "backupPasskey.attemptPending" },
    })
    expect(names).toEqual([])
  })

  it("draws a tag, creates its passkey, opens the account and claims the tag, naming the passkey's manager", async () => {
    const names: string[] = []
    const grants: string[] = []
    const held = account({
      tag: DRAWN,
      claimTag: (grant) => (grants.push(grant ?? ""), Promise.resolve()),
    })
    const wallet = booted({ created: () => Promise.resolve(found(held)) })
    const inPasswords = {
      created: { credentialId: "new", aaguid: APPLE_ICLOUD_AAGUIDS[0] },
    } as PasskeyCreation
    const page = (open = running(
      () => Promise.resolve(wallet),
      undefined,
      undefined,
      undefined,
      undefined,
      sheet(names, [() => Promise.resolve(inPasswords)]),
    ))
    await page.settled()
    expect(await page.request("signUp")).toEqual({
      ok: true,
      value: {
        address: ADDRESS,
        tag: DRAWN,
        passkeys: [{ credentialId: "new", manager: providerNameFor(APPLE_ICLOUD_AAGUIDS[0]) }],
      },
    })
    expect(names).toEqual([DRAWN])
    expect(grants).toEqual([GRANT])
    expect(stepsOf(page.states)).toEqual(["drawing", "creating", "opening", "claiming"])
    expect(page.states.find((state) => state.signUp?.step === "creating")?.signUp?.tag).toBe(DRAWN)
    expect(page.states.at(-1)).not.toHaveProperty("signUp")
    expect(page.states.at(-1)?.account).toMatchObject({ address: ADDRESS, tag: DRAWN })
  })

  /** The sign-up funnel's events the page posted, each with its props. */
  const funnel = (sent: { path: string; body: Record<string, unknown> }[]) =>
    sent
      .filter(({ path }) => path === "/svc/usage/events")
      .map(({ body }) => [body.event, body.props as Record<string, unknown> | undefined] as const)

  it("reports each step on the web's sign-up funnel, whatever the consent answer", async () => {
    const held = account({
      tag: DRAWN,
      claimTag: (_grant, onStage) => {
        onStage("derive")
        onStage("reserve")
        onStage("claim")
        return Promise.resolve()
      },
    })
    const wallet = booted({ created: () => Promise.resolve(found(held)) })
    const page = (open = running(
      () => Promise.resolve(wallet),
      undefined,
      undefined,
      undefined,
      undefined,
      sheet([]),
    ))
    await page.settled()
    expect(page.usage.enabled()).toBe(false)
    expect(await page.request("signUpOffered")).toEqual({ ok: true, value: null })
    expect(await page.request("signUpOffered")).toEqual({ ok: true, value: null })
    expect(await page.request("signUp")).toMatchObject({ ok: true })
    const ms = expect.any(Number) as number
    expect(funnel(page.sent)).toEqual([
      ["onboarding_started", { entry: "direct" }],
      ["onboarding_create_attempted", { attempt: "1" }],
      ["onboarding_tag_drawn", undefined],
      ["onboarding_account_created", { mode: "create", route: "random", duration_ms: ms }],
      ["onboarding_oxide_stage", { stage: "derive", prev_stage_ms: ms }],
      ["onboarding_oxide_stage", { stage: "claim", prev_stage_ms: ms }],
      ["onboarding_completed", { total_duration_ms: ms, named: true, resumed: false }],
      ["wallet_entered", { entry: "direct" }],
    ])
    for (const { body } of page.sent) {
      expect(body).toMatchObject({ platform: "ios", app_version: "1.0.0+202611271200" })
      expect(body).not.toHaveProperty("session_id")
    }
  })

  it("reports the step each try failed at, but not a closed passkey sheet", async () => {
    const draws = [() => Promise.reject(new Error("draw failed"))]
    const claims = [() => Promise.reject(new WalletError("registration.claimConflict"))]
    const held = account({
      tag: DRAWN,
      claimTag: () => claims.shift()?.() ?? Promise.resolve(),
    })
    const wallet = booted({
      drawTag: () => draws.shift()?.() ?? Promise.resolve({ tag: DRAWN, grantToken: GRANT }),
      created: () => Promise.resolve(found(held)),
    })
    const page = (open = running(
      () => Promise.resolve(wallet),
      undefined,
      undefined,
      undefined,
      undefined,
      sheet([], [closed]),
    ))
    await page.settled()
    expect(await page.request("signUp")).toMatchObject({ ok: false })
    expect(await page.request("signUp")).toMatchObject({ ok: false, failure: { code: "aborted" } })
    expect(await page.request("signUp")).toMatchObject({
      ok: false,
      failure: { code: "registration.claimConflict" },
    })
    expect(await page.request("signUp")).toMatchObject({ ok: true })
    expect(
      funnel(page.sent).map(([event, props]) => [event, props?.step ?? props?.attempt]),
    ).toEqual([
      ["onboarding_create_attempted", "1"],
      ["onboarding_failed", "draw"],
      ["onboarding_create_attempted", "2+"],
      ["onboarding_tag_drawn", undefined],
      ["onboarding_create_attempted", "2+"],
      ["onboarding_account_created", undefined],
      ["onboarding_failed", "claim"],
      ["onboarding_create_attempted", "2+"],
      ["onboarding_completed", undefined],
      ["wallet_entered", undefined],
    ])
  })

  it("goes on from the claim after the claim failed, with the same tag and passkey", async () => {
    const names: string[] = []
    let draws = 0
    let opens = 0
    const claims = [
      () => Promise.reject(new WalletError("registration.claimConflict")),
      () => Promise.resolve(),
    ]
    const held = account({ tag: DRAWN, claimTag: () => claims.shift()!() })
    const wallet = booted({
      drawTag: () => (draws++, Promise.resolve({ tag: DRAWN, grantToken: GRANT })),
      created: () =>
        Promise.resolve({ ...found(held), open: () => (opens++, Promise.resolve(held)) }),
    })
    const page = (open = running(
      () => Promise.resolve(wallet),
      undefined,
      undefined,
      undefined,
      undefined,
      sheet(names),
    ))
    await page.settled()
    expect(await page.request("signUp")).toMatchObject({
      ok: false,
      failure: { code: "registration.claimConflict" },
    })
    expect(page.states.at(-1)).not.toHaveProperty("account")
    expect(await page.request("signIn", SIGN_IN)).toMatchObject({
      ok: false,
      failure: { code: "invariant" },
    })
    expect(await page.request("signUp")).toEqual({
      ok: true,
      value: { address: ADDRESS, tag: DRAWN, passkeys: [{ credentialId: "new" }] },
    })
    expect({ draws, names, opens }).toEqual({ draws: 1, names: [DRAWN], opens: 1 })
  })

  it("draws the tag a tag step starts on once, and the sign-up claims it with its grant", async () => {
    const names: string[] = []
    const grants: (string | undefined)[] = []
    let draws = 0
    const held = account({
      tag: DRAWN,
      claimTag: (grant) => (grants.push(grant), Promise.resolve()),
    })
    const wallet = booted({
      drawTag: () => (draws++, Promise.resolve({ tag: DRAWN, grantToken: GRANT })),
      created: () => Promise.resolve(found(held)),
    })
    const page = (open = running(
      () => Promise.resolve(wallet),
      undefined,
      undefined,
      undefined,
      undefined,
      sheet(names),
    ))
    await page.settled()
    const [first, again] = await Promise.all([page.request("signUpTag"), page.request("signUpTag")])
    expect(first).toEqual({ ok: true, value: { tag: DRAWN } })
    expect(again).toEqual(first)
    expect(await page.request("signUp")).toMatchObject({ ok: true, value: { tag: DRAWN } })
    expect({ draws, names, grants }).toEqual({ draws: 1, names: [DRAWN], grants: [GRANT] })
  })

  it("answers whether a typed tag is free, as the claim server says", async () => {
    const answers: NameAvailability[] = ["available", "reserved", "blocked-reserved", "unknown"]
    const asked: string[] = []
    const wallet = booted({
      checkTag: (tag) => (asked.push(tag), Promise.resolve(answers.shift()!)),
    })
    const page = (open = running(() => Promise.resolve(wallet)))
    await page.settled()
    const status = async (tag: string) =>
      ((await page.request("checkTag", JSON.stringify({ tag }))) as { value: unknown }).value
    expect(await status("@Ada")).toEqual({ status: "available" })
    expect(await status("ada")).toEqual({ status: "taken" })
    expect(await status("ada")).toEqual({ status: "blocked" })
    expect(await status("ada")).toEqual({ status: "unknown" })
    expect(await status("not a tag!")).toEqual({ status: "invalid" })
    expect(asked).toEqual(["ada", "ada", "ada", "ada"])
  })

  it("claims a tag picked without a golden ticket with no grant, as a chosen name", async () => {
    const names: string[] = []
    const grants: (string | undefined)[] = []
    let draws = 0
    const held = account({
      tag: "mine",
      claimTag: (grant) => (grants.push(grant), Promise.resolve()),
    })
    const wallet = booted({
      drawTag: () => (draws++, Promise.resolve({ tag: DRAWN, grantToken: GRANT })),
      created: () => Promise.resolve(found(held)),
    })
    const page = (open = running(
      () => Promise.resolve(wallet),
      undefined,
      undefined,
      undefined,
      undefined,
      sheet(names),
    ))
    await page.settled()
    expect(await page.request("signUp", JSON.stringify({ tag: "@Mine" }))).toMatchObject({
      ok: true,
      value: { tag: "mine" },
    })
    expect({ draws, names, grants }).toEqual({ draws: 0, names: ["mine"], grants: [undefined] })
  })

  it("asks for the passkey again under the same tag when the person tries again", async () => {
    const names: string[] = []
    let draws = 0
    const wallet = booted({
      drawTag: () => (draws++, Promise.resolve({ tag: DRAWN, grantToken: GRANT })),
      created: () => Promise.resolve(found(account({ tag: DRAWN }))),
    })
    const page = (open = running(
      () => Promise.resolve(wallet),
      undefined,
      undefined,
      undefined,
      undefined,
      sheet(names, [closed]),
    ))
    await page.settled()
    expect(await page.request("signUp")).toMatchObject({ ok: false, failure: { code: "aborted" } })
    expect(await page.request("signUp")).toMatchObject({ ok: true, value: { tag: DRAWN } })
    expect({ draws, names }).toEqual({ draws: 1, names: [DRAWN, DRAWN] })
  })

  it("fails on a phone with no screen lock by its own code, with nothing to report, and goes on from the tag", async () => {
    const names: string[] = []
    let draws = 0
    const wallet = booted({
      drawTag: () => (draws++, Promise.resolve({ tag: DRAWN, grantToken: GRANT })),
      created: () => Promise.resolve(found(account({ tag: DRAWN }))),
    })
    const page = (open = running(
      () => Promise.resolve(wallet),
      undefined,
      undefined,
      undefined,
      undefined,
      sheet(names, [() => Promise.reject(new WalletError("passkey.noScreenLock"))]),
    ))
    await page.settled()
    expect(await page.request("signUp")).toEqual({
      ok: false,
      failure: { code: "passkey.noScreenLock" },
    })
    expect(await page.request("signUp")).toMatchObject({ ok: true, value: { tag: DRAWN } })
    expect({ draws, names }).toEqual({ draws: 1, names: [DRAWN, DRAWN] })
  })

  describe("from a paylink, once the app was closed partway", () => {
    const RP = "zk.money"
    const fragment = encodePaylinkInline({
      secret: new Fr(1n),
      paylinkType: "paylinkDirect",
      classId: new Fr(2n),
      chainId: 31337,
      fallbackKeyHash: new Fr(3n),
      rollupVersion: 1,
      escrowTagSecret: Grumpkin.generator,
    })
    const marker: TicketSignupStash = { fragment, schedule: { fee: "1", minDeposit: "0" } }
    const LINK = JSON.stringify({ link: "link-1", tag: "ada" })
    const OWN = JSON.stringify({ ...ASSERTION, credentialId: CREATION.created.credentialId })

    /** A launch over the data the last one saved, whose wallet opens `held`. */
    const launch = async (
      backend: MemoryBackend,
      held: OpenedAccount,
      prompts?: Parameters<typeof sheet>[1],
    ) => {
      const database = openDatabase(backend)
      const keys = ticketKeys(database)
      await keys.load()
      const tabStash = memoryTabStash()
      const opens = vi.fn(() => Promise.resolve(held))
      const account = { ...found(held), open: opens }
      const wallet = booted({
        page: {
          config: { network: "sandbox", rpId: RP },
          platform: { errors: { report: () => {} }, storage: { tabStash } },
          database,
          ticketKeys: keys,
        } as never,
        created: () => Promise.resolve(account),
        find: () => Promise.resolve(account),
      })
      const attempt = () => ticketSignupAttempt({ device: keys }, RP, fragment)
      const page = (open = running(
        () => Promise.resolve(wallet),
        undefined,
        undefined,
        undefined,
        undefined,
        sheet([], prompts),
        {
          linkClaims: (deps) => ({
            ...openLinkClaims(deps),
            ticket: () => marker,
            resuming: (id) => (boundPasskey(wallet.page, fragment) === id ? marker : undefined),
          }),
        },
      ))
      await page.settled()
      return { page, opens, attempt, tabStash }
    }

    it("starts over when no account was bound yet", async () => {
      const backend = memoryBackend()
      // The app goes while its passkey sheet is up.
      const first = await launch(backend, account(), [() => new Promise(() => {})])
      void first.page.request("signUp", LINK)
      await vi.waitFor(() => expect(first.attempt()).toMatchObject({ phase: "creating" }))
      first.page.stop()

      const claims = vi.fn(() => Promise.resolve())
      const second = await launch(backend, account({ tag: DRAWN, claimTag: claims }))
      expect(await second.page.request("signUp", LINK)).toMatchObject({ ok: true })
      expect(second.attempt()).toMatchObject({ credentialId: "new", l2Address: ADDRESS })
      expect(claims).toHaveBeenCalledOnce()
    })

    it("goes on with the bound account's claim at its log-in, and never makes a second account", async () => {
      const backend = memoryBackend()
      // The app goes while the claim runs, when the ticket may be spent.
      const first = await launch(backend, account({ claimTag: () => new Promise(() => {}) }))
      void first.page.request("signUp", LINK)
      await vi.waitFor(() => expect(first.attempt()).toMatchObject({ credentialId: "new" }))
      first.page.stop()

      const claimed: (TicketSignupStash | undefined)[] = []
      const claimTag: OpenedAccount["claimTag"] = async (_grant, _onStage, ticket) => {
        claimed.push(ticket)
        if (claimed.length === 1) throw new WalletError("timeout")
      }
      const second = await launch(backend, account({ tag: DRAWN, claimTag }))
      expect(await second.page.request("signUp", LINK)).toMatchObject({
        ok: false,
        failure: { code: "onboarding.signupExists" },
      })
      // A claim that fails again shows no account, and the next log-in goes on with the open one.
      expect(await second.page.request("signIn", OWN)).toMatchObject({ ok: false })
      expect(second.page.states.at(-1)?.account).toBeUndefined()
      expect(await second.page.request("signIn", OWN)).toMatchObject({
        ok: true,
        value: { tag: DRAWN },
      })
      expect(claimed).toEqual([marker, marker])
      expect(second.opens).toHaveBeenCalledOnce()
      expect(peekTicketSignup(second.tabStash)).toMatchObject({ fragment })
    })

    it("asks for no passkey and binds nothing for a ticket with no typed tag", async () => {
      const prompt = vi.fn(() => Promise.resolve(CREATION))
      const { page, attempt } = await launch(memoryBackend(), account(), [prompt])
      expect(await page.request("signUp", JSON.stringify({ link: "link-1" }))).toMatchObject({
        ok: false,
      })
      expect(prompt).not.toHaveBeenCalled()
      expect(attempt()).toBeNull()
      expect(await page.request("signUp", LINK)).toMatchObject({ ok: true })
    })

    it("claims nothing at another passkey's log-in", async () => {
      const backend = memoryBackend()
      const first = await launch(backend, account({ claimTag: () => new Promise(() => {}) }))
      void first.page.request("signUp", LINK)
      await vi.waitFor(() => expect(first.attempt()).toMatchObject({ credentialId: "new" }))
      first.page.stop()

      const claims = vi.fn(() => Promise.resolve())
      const second = await launch(backend, account({ tag: "ada", claimTag: claims }))
      expect(await second.page.request("signIn", SIGN_IN)).toMatchObject({ ok: true })
      expect(claims).not.toHaveBeenCalled()
      expect(peekTicketSignup(second.tabStash)).toBeNull()
    })
  })

  it("binds a paylink to the new account in the page that opens it, after clearing another account's", async () => {
    const RP = "zk.money"
    const fragment = encodePaylinkInline({
      secret: new Fr(1n),
      paylinkType: "paylinkDirect",
      classId: new Fr(2n),
      chainId: 31337,
      fallbackKeyHash: new Fr(3n),
      rollupVersion: 1,
      escrowTagSecret: Grumpkin.generator,
    })
    const marker: TicketSignupStash = { fragment, schedule: { fee: "1", minDeposit: "0" } }
    /** A launch's page over `backend`, whose stop closes its database as the phone's does. */
    const launch = async (backend: MemoryBackend, account: FoundAccount) => {
      const database = openDatabase(backend)
      const keys = ticketKeys(database)
      await keys.load()
      const page = {
        config: { network: "sandbox", rpId: RP },
        platform: { errors: { report: () => {} }, storage: { tabStash: memoryTabStash() } },
        database,
        ticketKeys: keys,
      }
      const wallet = booted({
        page: page as never,
        created: () => Promise.resolve(account),
        stop: () => {
          backend.failing.reads = true
          backend.failing.commits = true
          return Promise.resolve()
        },
      })
      return { page, wallet }
    }
    const markers: (TicketSignupStash | undefined)[] = []
    const held = account({
      tag: DRAWN,
      claimTag: (_grant, _onStage, ticket) => (markers.push(ticket), Promise.resolve()),
    })
    const launches = [
      await launch(memoryBackend(), found(account(), true)),
      await launch(memoryBackend(), found(held)),
    ]
    const boots = launches.map(
      ({ wallet }) =>
        () =>
          Promise.resolve(wallet),
    )
    const page = (open = running(
      () => boots.shift()!(),
      undefined,
      undefined,
      undefined,
      undefined,
      sheet([]),
      { linkClaims: (deps) => ({ ...openLinkClaims(deps), ticket: () => marker }) },
    ))
    await page.settled()
    expect(
      await page.request("signUp", JSON.stringify({ link: "link-1", tag: "ada" })),
    ).toMatchObject({
      ok: true,
      value: { tag: DRAWN },
    })
    const fresh = launches[1]!.page
    expect(
      loadTicketSignupAccount({ device: fresh.ticketKeys }, RP, linkIdentity(fragment)),
    ).toMatchObject({ credentialId: CREATION.created.credentialId, l2Address: ADDRESS })
    expect(peekTicketSignup(fresh.platform.storage.tabStash)).toMatchObject({ fragment })
    expect(markers).toEqual([marker])
  })

  it("counts a passkey iOS refused for an unverified domain under its own code, and reports it with consent", async () => {
    const wallet = booted({ created: () => Promise.resolve(found(account({ tag: DRAWN }))) })
    const unverified = () => Promise.reject(passkeyUnverified())
    const page = (open = running(
      () => Promise.resolve(wallet),
      undefined,
      undefined,
      undefined,
      undefined,
      sheet([], [unverified, unverified, unverified]),
    ))
    await page.settled()
    expect(await page.request("signUp")).toMatchObject({ ok: false })
    await page.request("savePrefs", JSON.stringify({ analyticsConsent: true }))
    expect(await page.request("signUp")).toMatchObject({ ok: false })
    await vi.waitFor(() =>
      expect(page.sent.filter(({ path }) => path === "/svc/usage/error-reports")).toHaveLength(1),
    )
    // The failure is no fault the app could report, and one report a page is enough.
    expect(await page.request("signUp")).toEqual({
      ok: false,
      failure: expect.not.objectContaining({ report: expect.anything() }),
    })
    expect(page.sent.filter(({ path }) => path === "/svc/usage/error-reports")).toHaveLength(1)
    expect(funnel(page.sent).filter(([event]) => event === "onboarding_failed")).toEqual([
      ["onboarding_failed", { step: "account", code: "passkey_unverified" }],
      ["onboarding_failed", { step: "account", code: "passkey_unverified" }],
      ["onboarding_failed", { step: "account", code: "passkey_unverified" }],
    ])
    expect(page.sent.find(({ path }) => path === "/svc/usage/error-reports")?.body).toMatchObject({
      title: PASSKEY_UNVERIFIED_TITLE,
      context: "signUp",
    })
  })

  it("leaves the way in to a sign-in after the person closed the passkey sheet", async () => {
    const page = (open = running(
      holding(account({ tag: "ada" })),
      undefined,
      undefined,
      undefined,
      undefined,
      sheet([], [closed]),
    ))
    await page.settled()
    expect(await page.request("signUp")).toMatchObject({ ok: false, failure: { code: "aborted" } })
    expect(await page.request("signIn", SIGN_IN)).toMatchObject({ ok: true, value: { tag: "ada" } })
  })

  it("is refused once an account has signed in", async () => {
    const page = (open = running(
      holding(account({ tag: "ada" })),
      undefined,
      undefined,
      undefined,
      undefined,
      sheet([]),
    ))
    await page.settled()
    expect(await page.request("signIn", SIGN_IN)).toMatchObject({ ok: true })
    expect(await page.request("signUp")).toMatchObject({
      ok: false,
      failure: { code: "invariant" },
    })
  })

  describe("with a second key", () => {
    const SECOND = { secondKey: { phoneKey: true } }
    const MADE = { credentialId: "phone", pubkey: "cd".repeat(64), secret: "ef".repeat(32) }
    const SEALED = {
      pubkeyHex: MADE.pubkey,
      credentialId: "0x01" as const,
      envelope: "0x02" as const,
    }
    /** The app's phone key, which makes `made`'s next answer for each prompt. */
    const phoneKey = (made: (() => Promise<typeof MADE | undefined>)[] = []) => ({
      forget: () => Promise.resolve(),
      state: () => Promise.resolve({ state: "none" as const }),
      make: () => made.shift()?.() ?? Promise.resolve(MADE),
      sign: () => Promise.resolve(undefined),
    })
    /** A sign-up whose wallet opens each second key it is given, and seals each phone key. */
    const signingUp = (made?: Parameters<typeof phoneKey>[0], sealed: unknown[] = []) => {
      const seconds: unknown[] = []
      const wallet = booted({
        created: (_creation, second) => (seconds.push(second), Promise.resolve(found(account()))),
        sealSecondKey: (_creation, key) => (sealed.push(key), Promise.resolve(SEALED)),
      })
      const page = (open = running(
        () => Promise.resolve(wallet),
        undefined,
        undefined,
        undefined,
        undefined,
        { ...sheet([]), phoneKey: phoneKey(made) },
      ))
      return { page, seconds, sealed }
    }
    const atChoosing = (page: ReturnType<typeof running>) =>
      vi.waitFor(() => expect(page.states.at(-1)?.signUp?.step).toBe("choosing"))

    it("waits at choosing, then opens the account with the phone key it sealed", async () => {
      const { page, seconds, sealed } = signingUp()
      await page.settled()
      const signedUp = page.request("signUp", JSON.stringify(SECOND))
      await atChoosing(page)
      expect(page.states.at(-1)?.signUp).toMatchObject({ phoneKey: true })
      expect(await page.request("signUpAction", JSON.stringify({ action: "phoneKey" }))).toEqual({
        ok: true,
        value: null,
      })
      expect(await signedUp).toMatchObject({ ok: true, value: { address: ADDRESS } })
      expect(sealed).toEqual([phoneKeyCreation(MADE)])
      expect(seconds).toEqual([SEALED])
      expect(stepsOf(page.states)).toEqual([
        "drawing",
        "creating",
        "choosing",
        "adding",
        "opening",
        "claiming",
      ])
    })

    it("names the passkey's manager while it offers a second key", async () => {
      const synced = {
        created: { credentialId: "new", aaguid: GPM_AAGUID },
        securityKey: false,
        backupEligible: true,
      } as PasskeyCreation
      const wallet = booted({ created: () => Promise.resolve(found(account())) })
      const page = (open = running(
        () => Promise.resolve(wallet),
        undefined,
        undefined,
        undefined,
        undefined,
        { ...sheet([], [() => Promise.resolve(synced)]), phoneKey: phoneKey() },
      ))
      await page.settled()
      const signedUp = page.request("signUp", JSON.stringify(SECOND))
      await atChoosing(page)
      expect(page.states.at(-1)?.signUp?.passkey).toEqual({
        manager: providerNameFor(GPM_AAGUID),
        securityKey: false,
        deviceBound: false,
      })
      await page.request("signUpAction", JSON.stringify({ action: "skip" }))
      expect(await signedUp).toMatchObject({ ok: true })
    })

    it("opens the account with its passkey alone when the person goes on without a second key", async () => {
      const { page, seconds, sealed } = signingUp()
      await page.settled()
      const signedUp = page.request("signUp", JSON.stringify(SECOND))
      await atChoosing(page)
      expect(await page.request("signUpAction", JSON.stringify({ action: "skip" }))).toEqual({
        ok: true,
        value: null,
      })
      expect(await signedUp).toMatchObject({ ok: true })
      expect({ seconds, sealed }).toEqual({ seconds: [undefined], sealed: [] })
    })

    it("waits at choosing again after the person closed the prompt, and takes another answer", async () => {
      const { page, seconds } = signingUp([() => Promise.resolve(undefined)])
      await page.settled()
      const signedUp = page.request("signUp", JSON.stringify(SECOND))
      await atChoosing(page)
      expect(
        await page.request("signUpAction", JSON.stringify({ action: "phoneKey" })),
      ).toMatchObject({ ok: false, failure: { code: "aborted" } })
      expect(page.states.at(-1)?.signUp?.step).toBe("choosing")
      expect(await page.request("signUpAction", JSON.stringify({ action: "phoneKey" }))).toEqual({
        ok: true,
        value: null,
      })
      expect(await signedUp).toMatchObject({ ok: true })
      expect(seconds).toEqual([SEALED])
    })

    it("keeps the second key when the claim failed, and asks for none on the next try", async () => {
      const claims = [() => Promise.reject(new WalletError("registration.claimConflict"))]
      const seconds: unknown[] = []
      const held = account({ claimTag: () => claims.shift()?.() ?? Promise.resolve() })
      const wallet = booted({
        created: (_creation, second) => (seconds.push(second), Promise.resolve(found(held))),
        sealSecondKey: () => Promise.resolve(SEALED),
      })
      const page = (open = running(
        () => Promise.resolve(wallet),
        undefined,
        undefined,
        undefined,
        undefined,
        { ...sheet([]), phoneKey: phoneKey() },
      ))
      await page.settled()
      const failed = page.request("signUp", JSON.stringify(SECOND))
      await atChoosing(page)
      await page.request("signUpAction", JSON.stringify({ action: "phoneKey" }))
      expect(await failed).toMatchObject({
        ok: false,
        failure: { code: "registration.claimConflict" },
      })
      expect(await page.request("signUp", JSON.stringify(SECOND))).toMatchObject({ ok: true })
      expect(seconds).toEqual([SEALED])
    })

    it("deletes the phone key whose seal failed, and makes another on the next pick", async () => {
      const seals = [() => Promise.reject(new Error("no network"))]
      const seconds: unknown[] = []
      const wallet = booted({
        created: (_creation, second) => (seconds.push(second), Promise.resolve(found(account()))),
        sealSecondKey: () => seals.shift()?.() ?? Promise.resolve(SEALED),
      })
      const key = { ...phoneKey(), make: vi.fn(() => Promise.resolve(MADE)), forget: vi.fn() }
      const page = (open = running(
        () => Promise.resolve(wallet),
        undefined,
        undefined,
        undefined,
        undefined,
        { ...sheet([]), phoneKey: key },
      ))
      await page.settled()
      const signedUp = page.request("signUp", JSON.stringify(SECOND))
      await atChoosing(page)
      const add = () => page.request("signUpAction", JSON.stringify({ action: "phoneKey" }))
      expect(await add()).toMatchObject({ ok: false })
      expect(page.states.at(-1)?.signUp?.step).toBe("choosing")
      expect(await add()).toEqual({ ok: true, value: null })
      expect(await signedUp).toMatchObject({ ok: true })
      expect(key.make).toHaveBeenCalledTimes(2)
      expect(key.forget).toHaveBeenCalledOnce()
      expect(seconds).toEqual([SEALED])
    })

    it.each(["ready", "unavailable"] as const)(
      "offers a phone key while another account's %s key sits in its slot, and makes one in the new account's",
      async (state) => {
        const slots = new Map([["cd".repeat(16), { state, pubkey: "ef".repeat(64) }]])
        const held = {
          ...phoneKey(),
          state: (slot: string) => Promise.resolve(slots.get(slot) ?? { state: "none" as const }),
          make: vi.fn((_slot: string) => Promise.resolve(MADE)),
        }
        const seconds: unknown[] = []
        const wallet = booted({
          created: (_creation, second) => (seconds.push(second), Promise.resolve(found(account()))),
          sealSecondKey: () => Promise.resolve(SEALED),
        })
        const page = (open = running(
          () => Promise.resolve(wallet),
          undefined,
          undefined,
          undefined,
          undefined,
          { ...sheet([]), phoneKey: held },
        ))
        await page.settled()
        const signedUp = page.request("signUp", JSON.stringify(SECOND))
        await atChoosing(page)
        await page.request("signUpAction", JSON.stringify({ action: "phoneKey" }))
        expect(await signedUp).toMatchObject({ ok: true })
        expect(held.make).toHaveBeenCalledExactlyOnceWith(SLOT)
        expect(seconds).toEqual([SEALED])
      },
    )

    it("offers no second key while the phone can't read the new account's slot", async () => {
      const seconds: unknown[] = []
      const wallet = booted({
        created: (_creation, second) => (seconds.push(second), Promise.resolve(found(account()))),
      })
      const unread = { ...phoneKey(), state: () => Promise.reject(new Error("no answer")) }
      const page = (open = running(
        () => Promise.resolve(wallet),
        undefined,
        undefined,
        undefined,
        undefined,
        { ...sheet([]), phoneKey: unread },
      ))
      await page.settled()
      expect(await page.request("signUp", JSON.stringify(SECOND))).toMatchObject({ ok: true })
      expect(seconds).toEqual([undefined])
      expect(stepsOf(page.states)).not.toContain("choosing")
    })

    it("refuses an answer when no sign-up waits for a second key", async () => {
      const { page } = signingUp()
      await page.settled()
      expect(await page.request("signUpAction", JSON.stringify({ action: "skip" }))).toMatchObject({
        ok: false,
        failure: { code: "invariant" },
      })
    })

    describe("a backup passkey", () => {
      const BACKUP_OFFER = { secondKey: { phoneKey: true, backupPasskey: true } }
      /** A backup passkey on a YubiKey, as passkey-web's backup creation returns it. */
      const BACKUP = {
        created: {
          credentialId: "key",
          pubkey: new Uint8Array(64),
          aaguid: YUBIKEY_5_SERIES_NFC_AAGUID,
          transports: ["nfc"],
          userHandle: new Uint8Array(),
          backupEligible: false,
        },
        slot: "first",
        prfOutput: new Uint8Array(32),
        securityKey: true,
      } as unknown as BackupPasskeyCreation
      /** A sign-up whose app creates each backup passkey `made` answers, on a phone that makes no phone key. */
      const backingUp = (
        made: (() => Promise<BackupPasskeyCreation>)[] = [],
        /** Each seal's and each claim's next answer. */
        {
          seals = [],
          claims = [],
        }: { seals?: (() => Promise<typeof SEALED>)[]; claims?: (() => Promise<void>)[] } = {},
      ) => {
        const seconds: unknown[] = []
        const sealed: unknown[] = []
        const sheets: unknown[] = []
        const asked: unknown[] = []
        const held = account({ claimTag: () => claims.shift()?.() ?? Promise.resolve() })
        const wallet = booted({
          created: (_creation, second) => (seconds.push(second), Promise.resolve(found(held))),
          sealSecondKey: (_creation, key) => (
            sealed.push(key), seals.shift()?.() ?? Promise.resolve(SEALED)
          ),
        })
        const page = (open = running(
          () => Promise.resolve(wallet),
          undefined,
          undefined,
          undefined,
          undefined,
          {
            ...sheet(
              [],
              [
                () =>
                  Promise.resolve({
                    ...CREATION,
                    created: { credentialId: "new", aaguid: GPM_AAGUID },
                  } as PasskeyCreation),
              ],
            ),
            backupCeremony: (backup) => (sheets.push(backup), {} as PasskeyCeremony),
            createBackupPasskey: (_ceremony, request) => {
              asked.push(request)
              return made.shift()?.() ?? Promise.resolve(BACKUP)
            },
          },
        ))
        return { page, seconds, sealed, sheets, asked }
      }

      it("creates it where the person picked, outside the passkey's manager, and opens the account with it", async () => {
        const { page, seconds, sealed, sheets, asked } = backingUp()
        await page.settled()
        const signedUp = page.request("signUp", JSON.stringify(BACKUP_OFFER))
        await atChoosing(page)
        // The phone makes no phone key, so the sheet offers the backup passkey alone.
        expect(page.states.at(-1)?.signUp).not.toHaveProperty("phoneKey")
        const add = { action: "backupPasskey", where: "securityKey" }
        expect(await page.request("signUpAction", JSON.stringify(add))).toEqual({
          ok: true,
          value: {
            manager: providerNameFor(YUBIKEY_5_SERIES_NFC_AAGUID),
            securityKey: true,
            deviceBound: true,
          },
        })
        expect(await signedUp).toMatchObject({ ok: true })
        expect(sheets).toEqual([{ exclude: "new", where: "securityKey" }])
        expect(asked).toEqual([{ name: DRAWN, signUpAaguid: GPM_AAGUID, where: "securityKey" }])
        expect(sealed).toEqual([BACKUP])
        expect(seconds).toEqual([SEALED])
      })

      it.each([
        {
          name: "the person closed the sheet",
          failed: new WalletError("aborted"),
          code: "aborted",
        },
        {
          name: "the passkey's own manager answered",
          failed: backupRefused("same-manager"),
          code: "passkey.backupRefused",
        },
      ])(
        "waits at choosing again when $name, and goes on without one",
        async ({ failed, code }) => {
          const { page, seconds, sealed } = backingUp([() => Promise.reject(failed)])
          await page.settled()
          const signedUp = page.request("signUp", JSON.stringify(BACKUP_OFFER))
          await atChoosing(page)
          expect(
            await page.request(
              "signUpAction",
              JSON.stringify({ action: "backupPasskey", where: "manager" }),
            ),
          ).toMatchObject({ ok: false, failure: { code } })
          expect(page.states.at(-1)?.signUp?.step).toBe("choosing")
          await page.request("signUpAction", JSON.stringify({ action: "skip" }))
          expect(await signedUp).toMatchObject({ ok: true })
          expect({ seconds, sealed }).toEqual({ seconds: [undefined], sealed: [] })
        },
      )

      it("words a backup the manager refused before saving it with nothing to delete", async () => {
        const refused = backupRefused("same-manager")
        const { page } = backingUp([() => Promise.reject(refused)])
        await page.settled()
        const signedUp = page.request("signUp", JSON.stringify(BACKUP_OFFER))
        await atChoosing(page)
        const pick = JSON.stringify({ action: "backupPasskey", where: "manager" })
        const { failure } = (await page.request("signUpAction", pick)) as {
          failure: { refusal?: { name: string; message: string } }
        }
        expect(failure.refusal?.name).toBe(refused.code)
        expect(failure.refusal?.message).toContain(errorCopy(refused, "fix"))
        expect(failure.refusal?.message).not.toContain(errorCopy(refused, "cleanup"))
        await page.request("signUpAction", JSON.stringify({ action: "skip" }))
        expect(await signedUp).toMatchObject({ ok: true })
      })

      const pickManager = (page: ReturnType<typeof running>) =>
        page.request("signUpAction", JSON.stringify({ action: "backupPasskey", where: "manager" }))

      it("keeps the backup when the claim failed, and creates none on the next try", async () => {
        const claims = [() => Promise.reject(new WalletError("registration.claimConflict"))]
        const { page, seconds, asked } = backingUp([], { claims })
        await page.settled()
        const failed = page.request("signUp", JSON.stringify(BACKUP_OFFER))
        await atChoosing(page)
        await pickManager(page)
        expect(await failed).toMatchObject({
          ok: false,
          failure: { code: "registration.claimConflict" },
        })
        expect(await page.request("signUp", JSON.stringify(BACKUP_OFFER))).toMatchObject({
          ok: true,
        })
        expect({ seconds, asked: asked.length }).toEqual({ seconds: [SEALED], asked: 1 })
      })

      it("waits at choosing again when the seal failed, and seals the next backup", async () => {
        const seals = [() => Promise.reject(new Error("no network"))]
        const { page, seconds, sealed } = backingUp([], { seals })
        await page.settled()
        const signedUp = page.request("signUp", JSON.stringify(BACKUP_OFFER))
        await atChoosing(page)
        const failed = (await pickManager(page)) as { ok: boolean; failure: object }
        expect(failed.ok).toBe(false)
        expect(failed.failure).not.toHaveProperty("refusal")
        expect(failed.failure).toMatchObject({ passkeyWritten: true })
        expect(page.states.at(-1)?.signUp?.step).toBe("choosing")
        expect(await pickManager(page)).toMatchObject({ ok: true })
        expect(await signedUp).toMatchObject({ ok: true })
        expect({ seconds, sealed: sealed.length }).toEqual({ seconds: [SEALED], sealed: 2 })
      })

      it("refuses a backup whose id no backup key carries, as the web does, and says it was saved", async () => {
        const seals = [() => Promise.reject(new BackupCredentialIdLengthError(200))]
        const { page } = backingUp([], { seals })
        await page.settled()
        const signedUp = page.request("signUp", JSON.stringify(BACKUP_OFFER))
        await atChoosing(page)
        expect(await pickManager(page)).toMatchObject({
          ok: false,
          failure: {
            code: "passkey.backupRefused",
            passkeyWritten: true,
            refusal: { name: "passkey.backupRefused" },
          },
        })
        await page.request("signUpAction", JSON.stringify({ action: "skip" }))
        expect(await signedUp).toMatchObject({ ok: true })
      })

      it("refuses a backup passkey the sign-up doesn't offer", async () => {
        const { page } = signingUp()
        await page.settled()
        const signedUp = page.request("signUp", JSON.stringify(SECOND))
        await atChoosing(page)
        expect(await pickManager(page)).toMatchObject({ ok: false, failure: { code: "invariant" } })
        await page.request("signUpAction", JSON.stringify({ action: "skip" }))
        expect(await signedUp).toMatchObject({ ok: true })
      })

      it("refuses a phone key the sign-up doesn't offer", async () => {
        const { page } = backingUp()
        await page.settled()
        const signedUp = page.request("signUp", JSON.stringify(BACKUP_OFFER))
        await atChoosing(page)
        expect(
          await page.request("signUpAction", JSON.stringify({ action: "phoneKey" })),
        ).toMatchObject({ ok: false, failure: { code: "invariant" } })
        await page.request("signUpAction", JSON.stringify({ action: "skip" }))
        expect(await signedUp).toMatchObject({ ok: true })
      })
    })

    it("asks for no second key when the app offers none", async () => {
      const { page, seconds } = signingUp()
      await page.settled()
      expect(await page.request("signUp")).toMatchObject({ ok: true })
      expect(seconds).toEqual([undefined])
      expect(stepsOf(page.states)).not.toContain("choosing")
    })

    it("offers no second key in a page built without the multi-passkey flow", async () => {
      const seconds: unknown[] = []
      const wallet = booted({
        created: (_creation, second) => (seconds.push(second), Promise.resolve(found(account()))),
      })
      const page = (open = running(
        () => Promise.resolve(wallet),
        undefined,
        undefined,
        undefined,
        undefined,
        { ...sheet([]), phoneKey: phoneKey(), multiPasskey: false },
      ))
      await page.settled()
      const offer = { secondKey: { phoneKey: true, backupPasskey: true } }
      expect(await page.request("signUp", JSON.stringify(offer))).toMatchObject({ ok: true })
      expect(seconds).toEqual([undefined])
      expect(stepsOf(page.states)).not.toContain("choosing")
    })
  })

  it("is refused in a page with no app to ask for a passkey", async () => {
    const page = (open = running(holding(account())))
    await page.settled()
    expect(await page.request("signUp")).toMatchObject({
      ok: false,
      failure: { code: "invariant" },
    })
  })
})

describe("engine payments", () => {
  const PAYMENT = JSON.stringify({ amount: "5", tag: "bob" })
  /** A payment refused while `detail` runs. */
  const inFlight = (detail: string) => ({
    ok: false,
    failure: { code: "operation.running", detail, report: expect.any(String) },
  })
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
    {
      method: "shareRequestLink",
      params: '{"id":"request-1"}',
      value: { url: SHORT_REQUEST_LINK },
    },
    { method: "requestFromContact", params: '{"amount":"5","tag":"bob"}', value: null },
    { method: "readScan", params: '{"text":"bob"}', value: { kind: "searchTag", tag: "bob" } },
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

  it("stops a request to a contact once the page that asked it closes", async () => {
    const page = (open = running(
      holding(
        account({
          requestFromContact: (_request, signal) =>
            new Promise((_resolve, reject) =>
              signal.addEventListener("abort", () =>
                reject(new WalletError("aborted", "the contact page closed")),
              ),
            ),
        }),
      ),
    ))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    const asked = page.request("requestFromContact", '{"amount":"5","tag":"bob"}')
    expect(await page.request("abandonContactRequest", "null")).toEqual({ ok: true, value: null })
    expect(await asked).toMatchObject({ ok: false, failure: { code: "aborted" } })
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

  it("shows the payment an earlier page left once its account opens", async () => {
    const left: PaymentRun = {
      ...{ kind: "send", flow: "send", amount: "25", tag: "ann", startedAt: 1 },
      ...{ step: "sending", since: 2, restored: true },
    }
    const held = account({ bridged: { ...bridged(), lastPayment: () => Promise.resolve(left) } })
    const page = (open = running(holding(held)))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    expect(run(page)).toEqual(left)
    await page.request("send", PAYMENT)
    expect(run(page)).toMatchObject({ amount: "5", tag: "bob" })
  })

  it("pauses payments while a key's add moves the balance, and says so", async () => {
    const moving = memoryStore(true)
    const page = (open = running(holding(account({ moving: moving.readonly }))))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    expect(page.states.at(-1)?.account?.moving).toBe(true)
    expect(await page.request("send", PAYMENT)).toMatchObject({
      ok: false,
      failure: { code: "backupPasskey.balanceMoving" },
    })

    moving.set(false)
    await vi.waitFor(() => expect(page.states.at(-1)?.account?.moving).toBeUndefined())
    expect(await page.request("send", PAYMENT)).toMatchObject({ ok: true })
  })

  it.each([
    { kind: "createPaylink", code: "backupPasskey.linkWaits" },
    { kind: "moveSavings", code: "backupPasskey.savingsWaits" },
  ])("holds a $kind until a key's add switched the account", async ({ kind, code }) => {
    const page = (open = running(holding(account({ switching: memoryStore(true).readonly }))))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    expect(await page.request(kind, PAYMENT)).toMatchObject({ ok: false, failure: { code } })
    expect(await page.request("send", PAYMENT)).toMatchObject({ ok: true })
  })

  it("holds no payment for a key's add in a page built without the multi-passkey flow", async () => {
    const held = account({
      moving: memoryStore(true).readonly,
      switching: memoryStore(true).readonly,
    })
    const page = (open = running(holding(held), undefined, undefined, false, undefined, {
      ...BROWSER,
      multiPasskey: false,
    }))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    expect(page.states.at(-1)?.account?.moving).toBeUndefined()
    expect(await page.request("send", PAYMENT)).toMatchObject({ ok: true })
    expect(await page.request("createPaylink", '{"amount":"5"}')).toMatchObject({ ok: true })
    const move = { direction: "out", amount: "21" }
    expect(await page.request("moveSavings", JSON.stringify(move))).toMatchObject({ ok: true })
  })

  it("says the account's @tag is registering until its registration lands", async () => {
    const registering = memoryStore(true)
    const page = (open = running(holding(account({ registering: registering.readonly }))))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    expect(page.states.at(-1)?.account?.registering).toBe(true)
    registering.set(false)
    expect(page.states.at(-1)?.account).not.toHaveProperty("registering")
  })

  it("says the registration waits for its deposit only while the @tag registers", async () => {
    const registering = memoryStore(true)
    const owed = memoryStore(true)
    const held = account({ registering: registering.readonly, registrationOwed: owed.readonly })
    const page = (open = running(holding(held)))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    expect(page.states.at(-1)?.account?.registrationOwed).toBe(true)
    owed.set(false)
    expect(page.states.at(-1)?.account).not.toHaveProperty("registrationOwed")
    owed.set(true)
    registering.set(false)
    expect(page.states.at(-1)?.account).not.toHaveProperty("registrationOwed")
  })

  it("says the account's registration has yet to reach the rollup until it has", async () => {
    const rail = memoryStore(true)
    const page = (open = running(holding(account({ railPending: rail.readonly }))))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    expect(page.states.at(-1)?.account?.railPending).toBe(true)
    rail.set(false)
    expect(page.states.at(-1)?.account).not.toHaveProperty("railPending")
  })

  it("says the account's @tag never registered once nothing holds Log out", async () => {
    const unregistered = memoryStore(true)
    const page = (open = running(holding(account({ unregistered: unregistered.readonly }))))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    expect(page.states.at(-1)?.account?.unregistered).toBe(true)
    unregistered.set(false)
    expect(page.states.at(-1)?.account).not.toHaveProperty("unregistered")
  })

  it("says the queued payment a restart dropped until the app asks for a payment", async () => {
    const db = openDatabase(memoryBackend())
    const page = (open = running(holding(account({ queued: await openQueued(db) }))))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    const hold = { action: "hold", kind: "send", amount: "5", tag: "bob" }
    expect(await page.request("queueAction", JSON.stringify(hold))).toEqual({
      ok: true,
      value: null,
    })
    open.stop()
    open.engine.close()
    const next = (open = running(holding(account({ queued: await openQueued(db) }))))
    await next.settled()
    await next.request("signIn", SIGN_IN)
    expect(next.states.at(-1)?.account?.dropped).toEqual({ kind: "send", amount: "5", tag: "bob" })
    await next.request("send", PAYMENT)
    expect(next.states.at(-1)?.account?.dropped).toBeUndefined()
  })

  it("keeps no queued payment the person cancelled, and refuses one it cannot read", async () => {
    const db = openDatabase(memoryBackend())
    const page = (open = running(holding(account({ queued: await openQueued(db) }))))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    await page.request("queueAction", '{"action":"hold","kind":"send","amount":"5"}')
    await page.request("queueAction", '{"action":"forget"}')
    expect(
      await page.request("queueAction", '{"action":"hold","kind":"swap","amount":"5"}'),
    ).toMatchObject({ ok: false, failure: { code: "invariant" } })
    expect((await openQueued(db)).dropped.get()).toBeUndefined()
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

  it("names a Savings move's direction, as its flow says it", async () => {
    const page = (open = running(holding(account())))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    const move = { direction: "out", amount: "21" }
    expect(await page.request("moveSavings", JSON.stringify(move))).toEqual({
      ok: true,
      value: SENT,
    })
    expect(run(page)).toMatchObject({ kind: "moveSavings", amount: "21", move: "out" })
  })

  it("keeps the contact's request a failed send paid, and a queued one's, for Try again", async () => {
    const db = openDatabase(memoryBackend())
    const held = account({
      queued: await openQueued(db),
      bridged: bridged({ send: () => Promise.reject(new WalletError("tx.failed")) }),
    })
    const page = (open = running(holding(held)))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    const pays = { amount: "5", tag: "bob", requestId: "r1" }
    expect(await page.request("send", JSON.stringify(pays))).toMatchObject({ ok: false })
    expect(run(page)).toMatchObject({ ...pays, failure: { code: "tx.failed" } })
    await page.request("queueAction", JSON.stringify({ action: "hold", kind: "send", ...pays }))
    expect((await openQueued(db)).dropped.get()).toEqual({ kind: "send", ...pays })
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
    expect(await page.request("createPaylink", '{"amount":"9"}')).toEqual(
      inFlight("a payment runs: send"),
    )
    expect(run(page)).toEqual(before)
    first.pass()
    await reply
    earlier.set([{ operationId: "send-1", flow: "send", state: "sent" } as OperationRecord])
    expect(await page.request("send", PAYMENT)).toEqual(inFlight("running: send"))
    earlier.set([])
    expect(await page.request("send", PAYMENT)).toEqual({ ok: true, value: SENT })
  })

  /**
   * A page whose sends stop at their gate until `simulated` passes, as a simulation ignores a drop
   * until it ends. Each send's Operation runs until its flow ends.
   */
  const preparing = async (seconds = memoryStore(0)) => {
    const simulated = gate()
    const ops = memoryStore<readonly OperationRecord[]>([])
    let runs = 0
    const page = (open = running(
      holding(
        account({
          running: ops.readonly,
          seconds: seconds.readonly,
          bridged: bridged({
            send: async (_params, _link, confirm) => {
              runs++
              if (!confirm) return SENT
              const operation = { operationId: `send-${runs}`, flow: "send", startedAt: Date.now() }
              ops.set([...ops.get(), operation as OperationRecord])
              try {
                await simulated.passed
                await confirm
                return SENT
              } finally {
                ops.set(ops.get().filter((r) => r !== operation))
              }
            },
          }),
        }),
      ),
    ))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    await page.request("prepareSend", JSON.stringify({ send: JSON.parse(PAYMENT) }))
    await vi.waitFor(() => expect(ops.get()).toHaveLength(1))
    return { page, ops, simulated, runs: () => runs }
  }

  it("pays at once when the prepared send was for other params, while it is still on its way to its passkey", async () => {
    const { page, simulated, runs } = await preparing()
    const reply = page.request("send", JSON.stringify({ amount: "6", tag: "bob" }))
    await vi.waitFor(() => expect(runs()).toBe(2))
    expect(await reply).toEqual({ ok: true, value: SENT })
    simulated.pass()
  })

  it("prepares an edited send while the one it replaced is still on its way to its passkey, and pays with it", async () => {
    const { page, simulated, runs } = await preparing()
    const edited = { amount: "6", tag: "bob" }
    await page.request("prepareSend", JSON.stringify({ send: edited }))
    await vi.waitFor(() => expect(runs()).toBe(2))
    const reply = page.request("send", JSON.stringify(edited))
    simulated.pass()
    expect(await reply).toEqual({ ok: true, value: SENT })
    expect(runs()).toBe(2)
  })

  it("drops a prepared send the person leaves until the page's clock passes its wait", async () => {
    const seconds = memoryStore(0)
    const { ops, simulated } = await preparing(seconds)
    simulated.pass()
    seconds.set(Date.now() + 60_000)
    await vi.waitFor(() => expect(ops.get()).toEqual([]))
  })

  it("drops the prepared send once the form makes none", async () => {
    const { page, ops, simulated } = await preparing()
    await page.request("prepareSend", "{}")
    simulated.pass()
    await vi.waitFor(() => expect(ops.get()).toEqual([]))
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
    expect(await page.request("send", PAYMENT)).toEqual({
      ok: false,
      failure: { code: c.code, report: expect.any(String) },
    })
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

  it.each([
    { revert: "Existing nullifier", said: { linkCancel: "spent" } },
    { revert: "Invalid expiration timestamp", said: { linkCancel: "windowClosed" } },
    { revert: "node said no", said: { report: expect.any(String) } },
  ] as const)("says a cancel that reverted with $revert moved nothing", async (c) => {
    const cancelPaylink = () => Promise.reject(new Error(c.revert))
    const page = (open = running(holding(account({ bridged: bridged({ cancelPaylink }) }))))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    const failure = { code: "unknown", detail: c.revert, ...c.said }
    expect(await page.request("cancelPaylink", '{"id":"link-1"}')).toEqual({ ok: false, failure })
    expect(run(page)).toMatchObject({ kind: "cancelPaylink", amount: "5", failure })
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

  it("reads the balance again once an Operation ends, ahead of the scan's cadence", async () => {
    vi.useFakeTimers()
    const figure = memoryStore<EngineBalance | undefined>({ ...DAI, complete: true })
    const ops = memoryStore<readonly OperationRecord[]>([
      { operationId: "send-1", state: "sent" } as OperationRecord,
    ])
    const held = account({
      running: ops.readonly,
      balance: figure.readonly,
      refresh: async () => figure.set({ ...DAI, atomic: "7", complete: true }),
    })
    const page = (open = running(holding(held)))
    await vi.advanceTimersByTimeAsync(0)
    await page.request("signIn", SIGN_IN)
    await vi.advanceTimersByTimeAsync(0)
    expect(page.balance()?.atomic).toBe(ATOMIC.toString())
    ops.set([])
    await vi.advanceTimersByTimeAsync(0)
    expect(page.balance()?.atomic).toBe("7")
  })
})

describe("engine lifecycle", () => {
  it.each([
    { name: "its Operation holds the transaction's hash", hashed: true },
    { name: "the publish ends before that", hashed: false },
  ])(
    "has the app hold background time while a link's first hand-out publishes, until $name",
    async ({ hashed }) => {
      const operations = memoryStore<RecordsView<OperationView>>({
        records: [],
        loaded: true,
        failed: false,
      })
      const publishing = memoryStore(true)
      const page = (open = running(
        holding(
          account({
            bridged: bridged({}, operations),
            shareRequestLink: () => ({ url: SHORT_REQUEST_LINK, publishing: publishing.readonly }),
          }),
        ),
      ))
      await page.settled()
      await page.request("signIn", SIGN_IN)
      expect(await page.request("shareRequestLink", '{"id":"request-1"}')).toEqual({
        ok: true,
        value: { url: SHORT_REQUEST_LINK },
      })
      const begun = Date.now()
      await vi.waitFor(() =>
        expect(page.states.at(-1)?.busy).toEqual({ work: ["shareRequestLink"] }),
      )
      expect(page.holds).toEqual([true])
      const op = (state: OperationView["state"], startedAt: number): OperationView => ({
        operationId: `request-link-${startedAt}`,
        flow: "request-link",
        state,
        startedAt,
      })
      // An earlier publish's, and this one's before its transaction, leave the hold on.
      operations.set({
        records: [op("sent", begun - 60_000), op("local", begun)],
        loaded: true,
        failed: false,
      })
      await new Promise((resolve) => setTimeout(resolve))
      expect(page.holds).toEqual([true])
      if (hashed) operations.set({ records: [op("sent", begun)], loaded: true, failed: false })
      else publishing.set(false)
      await vi.waitFor(() => expect(page.holds).toEqual([true, false]))
      expect(page.states.at(-1)?.busy).toBeUndefined()
    },
  )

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
  const unknown = {
    ok: false,
    failure: { code: "invariant", detail: expect.any(String), report: expect.any(String) },
  }

  it.each([
    { method: "blockNumber", params: "null", boot: ready, reply: { ok: true, value: BLOCK } },
    {
      method: "blockNumber",
      params: "null",
      boot: () => Promise.reject(new WalletError("wallet.notReady")),
      reply: { ok: false, failure: { code: "wallet.notReady", report: expect.any(String) } },
    },
    { method: "constructor", params: "null", boot: ready, reply: unknown },
    { method: "blockNumber", params: "{", boot: ready, reply: unknown },
  ])("$method($params) replies $reply.ok over the page's entry", async (request) => {
    const page = (open = running(request.boot))
    await page.settled()
    expect(await page.request(request.method, request.params)).toEqual(request.reply)
  })
})

describe("engine links", () => {
  const LINK = JSON.stringify({ url: "https://zk.money/link#garbage" })
  const REQUEST = JSON.stringify({ url: "https://zk.money/request#garbage" })

  it("holds a paylink under an id and shows its read before any sign-in, until it closes", async () => {
    const page = (open = running(() => Promise.resolve(booted())))
    await page.settled()
    expect(await page.subscribe("l", "linkClaim")).toEqual({ ok: true, value: null })
    const opened = (await page.request("openLink", LINK)) as { value: { id: string } }
    expect(opened).toEqual({ ok: true, value: { kind: "paylink", id: expect.any(String) } })
    expect(await page.request("openLink", LINK)).toEqual(opened)
    const { id } = opened.value
    await vi.waitFor(() =>
      expect(page.posted("l")?.l).toMatchObject({ id, refused: "unreadable", signedIn: false }),
    )
    expect(await page.request("closeLink", JSON.stringify({ id }))).toEqual({
      ok: true,
      value: null,
    })
    await vi.waitFor(() => expect(page.posted("l")?.l).toBeNull())
    expect(JSON.stringify(page.stored)).not.toContain("garbage")
  })

  it("gives a scanned paylink an id, and refuses a claim or a read again of a link it can't read", async () => {
    const held = account({
      readScan: () => Promise.resolve({ kind: "paylink", fragment: "garbage" }),
    })
    const page = (open = running(holding(held)))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    const scanned = (await page.request("readScan", JSON.stringify({ text: "garbage" }))) as {
      value: { id: string }
    }
    expect(scanned).toEqual({ ok: true, value: { kind: "paylink", id: expect.any(String) } })
    const refused = { ok: false, failure: { code: "invariant" } }
    const id = JSON.stringify({ id: scanned.value.id })
    expect(await page.request("claimPaylink", id)).toMatchObject(refused)
    expect(await page.request("readLinkAgain", id)).toMatchObject(refused)
  })

  it("holds a request link under an id and shows its read before any sign-in, and its send carries the requester's pin", async () => {
    const held = account({
      readScan: () => Promise.resolve({ kind: "request", fragment: "garbage" }),
    })
    const page = (open = running(holding(held)))
    await page.settled()
    expect(await page.subscribe("r", "linkRequest")).toEqual({ ok: true, value: null })
    const opened = (await page.request("openLink", REQUEST)) as { value: { id: string } }
    expect(opened).toEqual({ ok: true, value: { kind: "request", id: expect.any(String) } })
    const id = JSON.stringify({ id: opened.value.id })
    await vi.waitFor(() =>
      expect(page.posted("r")?.r).toMatchObject({
        id: opened.value.id,
        refused: "unreadable",
        signedIn: false,
      }),
    )
    // Try again reads the request link again, where a paylink's would refuse a link it can't read.
    expect(await page.request("readLinkAgain", id)).toEqual({ ok: true, value: null })
    expect(await page.request("closeLink", id)).toEqual({ ok: true, value: null })
    await vi.waitFor(() => expect(page.posted("r")?.r).toBeNull())
    await page.request("signIn", SIGN_IN)
    expect(await page.request("readScan", JSON.stringify({ text: "garbage" }))).toEqual({
      ok: true,
      value: { kind: "request", id: expect.any(String) },
    })
    const pays = { amount: "5", tag: "bob", requestId: "r1", requesterPin: ADDRESS }
    expect(await page.request("send", JSON.stringify(pays))).toEqual({ ok: true, value: SENT })
    expect(page.payment.run.get()).toMatchObject(pays)
  })
})

describe("engine passkey creation", () => {
  const recording = (userHandle: string) =>
    JSON.stringify({ userHandle, created: registration(), read })
  const ADA = bytesToHex(encodeUserHandle("ada"))
  const refused = {
    ok: false,
    failure: { code: "invariant", detail: expect.any(String), report: expect.any(String) },
  }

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
      failure: {
        code: "invariant",
        detail: expect.any(String),
        passkeyWritten: true,
        report: expect.any(String),
      },
    })
  })

  it("refuses a passkey once an account has signed in, since the app signs with the new one", async () => {
    const page = (open = running(holding(account())))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    expect(await page.request("createPasskeyFromRecord", recording(ADA))).toEqual(refused)
  })
})

describe("engine usage and reports", () => {
  it("sends usage only while the person agrees to share it", async () => {
    const page = (open = running(() => Promise.resolve(booted())))
    await page.settled()
    expect(page.usage.enabled()).toBe(false)
    await page.request("savePrefs", JSON.stringify({ analyticsConsent: true }))
    expect(page.usage.enabled()).toBe(true)
    await page.request("savePrefs", JSON.stringify({ analyticsConsent: false }))
    expect(page.usage.enabled()).toBe(false)
  })

  it("keeps the agreement the phone saved", async () => {
    const saved = { hideBalances: false, biometricUnlock: true, analyticsConsent: true }
    const page = (open = running(() => Promise.resolve(booted()), undefined, saved))
    await page.settled()
    expect(page.usage.enabled()).toBe(true)
  })

  /** The events the page sent to the usage proxy, with consent or without. */
  const events = (page: ReturnType<typeof running>) =>
    page.sent.filter((s) => s.path === "/svc/usage/events").map((s) => s.body)
  /** Sent on the consented stream, which names the install. */
  const consented = (event: string, props: object) =>
    expect.objectContaining({ event, platform: "ios", session_id: expect.any(String), props })
  const AGREED = { ...NONE_SET, analyticsConsent: true }

  it("counts the wallet the page boots as the web's pxe_boot_completed, once, with its tries", async () => {
    vi.useFakeTimers()
    let tries = 0
    const boot = () =>
      ++tries === 1 ? Promise.reject(new Error("disk full")) : Promise.resolve(booted())
    const page = (open = running(boot, undefined, AGREED))
    await vi.advanceTimersByTimeAsync(0)
    expect(events(page)).toEqual([])
    await vi.advanceTimersByTimeAsync(2_000)
    expect(page.states.at(-1)?.wallet).toBe("ready")
    expect(events(page)).toEqual([
      consented("pxe_boot_completed", { duration_ms: 2_000, attempts: 2 }),
    ])
  })

  it("counts a page's wallet once, though a sign-in boots it again over another account's data", async () => {
    const boots = [
      () => Promise.resolve(booted({ find: () => Promise.resolve(found(account(), true)) })),
      holding(account({ tag: "fresh" })),
    ]
    const page = (open = running(() => boots.shift()!(), undefined, AGREED))
    await page.settled()
    expect(await page.request("signIn", SIGN_IN)).toMatchObject({ ok: true })
    expect(boots).toEqual([])
    const boot = events(page).filter((e) => e.event === "pxe_boot_completed")
    expect(boot).toEqual([
      consented("pxe_boot_completed", { duration_ms: expect.any(Number), attempts: 1 }),
    ])
  })

  it("counts no boot the person has not agreed to share", async () => {
    const page = (open = running(() => Promise.resolve(booted())))
    await page.settled()
    expect(events(page)).toEqual([])
  })

  it("reports each opening of the Withdraw page as the web's picker, only with the person's agreement", async () => {
    const page = (open = running(() => Promise.resolve(booted())))
    await page.settled()
    expect(await page.request("withdrawOpened")).toEqual({ ok: true, value: null })
    expect(events(page)).toEqual([])
    await page.request("savePrefs", JSON.stringify({ analyticsConsent: true }))
    await page.request("withdrawOpened")
    await page.request("withdrawOpened")
    const opened = consented("withdraw_opened", { method: "picker" })
    expect(events(page)).toEqual([opened, opened])
  })

  it("names a failed boot for the app's Report, and sends it with the app's release", async () => {
    vi.useFakeTimers()
    const page = (open = running(() => Promise.reject(new Error("disk full"))))
    await vi.advanceTimersByTimeAsync(0)
    const report = page.states.at(-1)?.failure?.report
    expect(report).toMatch(/^[0-9a-f-]{36}$/)
    await page.request("savePrefs", JSON.stringify({ hideBalances: true }))
    expect(page.states.at(-1)?.failure?.report).toBe(report)
    const sent = page.request("sendReport", JSON.stringify({ failure: report, title: "Boot" }))
    await vi.advanceTimersByTimeAsync(0)
    expect(await sent).toEqual({ ok: true, value: true })
    expect(page.sent).toEqual([
      {
        path: "/svc/usage/error-reports",
        body: expect.objectContaining({
          title: "Boot",
          context: "boot",
          platform: "ios",
          app_version: "1.0.0+202611271200",
        }),
      },
    ])
  })

  it("counts a sign-in iOS refused for an unverified domain, and reports it only with the person's agreement", async () => {
    const page = (open = running(() => Promise.resolve(booted())))
    await page.settled()
    const pinned = await page.request(
      "reportPasskeyUnverified",
      JSON.stringify({ method: "pinned" }),
    )
    expect(pinned).toEqual({ ok: true, value: false })
    expect(page.sent).toEqual([
      {
        path: "/svc/usage/events",
        body: expect.objectContaining({
          event: "login_failed",
          props: { method: "pinned", code: "passkey_unverified" },
        }),
      },
    ])
    await page.request("savePrefs", JSON.stringify({ analyticsConsent: true }))
    page.sent.length = 0
    const chooser = await page.request(
      "reportPasskeyUnverified",
      JSON.stringify({ method: "chooser" }),
    )
    expect(chooser).toEqual({ ok: true, value: true })
    expect(page.sent).toEqual([
      {
        path: "/svc/usage/events",
        body: expect.objectContaining({
          event: "login_failed",
          props: { method: "chooser", code: "passkey_unverified" },
        }),
      },
      {
        path: "/svc/usage/error-reports",
        body: expect.objectContaining({
          title: PASSKEY_UNVERIFIED_TITLE,
          context: "signIn",
          platform: "ios",
        }),
      },
    ])
    page.sent.length = 0
    const again = await page.request(
      "reportPasskeyUnverified",
      JSON.stringify({ method: "chooser" }),
    )
    expect(again).toEqual({ ok: true, value: false })
    expect(page.sent.map(({ path }) => path)).toEqual(["/svc/usage/events"])
  })

  it("reports a page the phone ended while the account opened, only with the person's agreement", async () => {
    const page = (open = running(() => Promise.resolve(booted())))
    await page.settled()
    const reply = await page.request("reportPageLoss", JSON.stringify({ losses: 2 }))
    expect(reply).toEqual({ ok: true, value: false })
    expect(page.sent).toEqual([])
    await page.request("savePrefs", JSON.stringify({ analyticsConsent: true }))
    page.sent.length = 0
    const sent = await page.request("reportPageLoss", JSON.stringify({ losses: 2 }))
    expect(sent).toEqual({ ok: true, value: true })
    expect(page.sent).toEqual([
      {
        path: "/svc/usage/error-reports",
        body: expect.objectContaining({
          title: PAGE_LOSS_TITLE,
          context: "pageLoss",
          platform: "ios",
        }),
      },
    ])
  })

  it("reports a screen of the app that crashed, on the person's tap whatever they chose", async () => {
    const page = (open = running(() => Promise.resolve(booted())))
    await page.settled()
    const crash = {
      title: "This screen stopped working.",
      name: "TypeError",
      message: "undefined is not a function",
    }
    expect(await page.request("reportCrash", JSON.stringify(crash))).toEqual({
      ok: true,
      value: true,
    })
    expect(page.sent).toEqual([
      {
        path: "/svc/usage/error-reports",
        body: expect.objectContaining({ title: crash.title, context: "crash", platform: "ios" }),
      },
    ])
    for (const part of [crash.name, crash.message])
      expect(page.sent[0]?.body.message).toContain(part)
  })

  it("refuses to report a failure it does not hold, and sends nothing", async () => {
    const page = (open = running(() => Promise.resolve(booted())))
    await page.settled()
    const reply = await page.request("sendReport", JSON.stringify({ failure: "gone", title: "t" }))
    expect(reply).toMatchObject({ ok: false, failure: { code: "invariant" } })
    expect(page.sent).toEqual([])
  })

  it("gives a sign-out's failure no id, since the page reloads", async () => {
    const page = (open = running(
      () => Promise.resolve(booted()),
      () => Promise.reject(new Error("locked")),
    ))
    await page.settled()
    await page.request("signIn", SIGN_IN)
    const reply = (await page.request("signOut")) as { failure: object }
    expect(reply.failure).not.toHaveProperty("report")
  })
})
