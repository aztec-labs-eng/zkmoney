// @vitest-environment node
/**
 * The deposit screen's flow over a wallet, the rail's reads and an owed registration the test
 * writes: the steps held across the connect picker and the account grant, the sheet the deposit
 * modal shows, the funds the watched address shows, the pool read on open, and what holds new
 * funding.
 */
import { afterEach, describe, expect, it, vi } from "vitest"
import type { Address, Hex } from "viem"
import { WalletError } from "@obsidion/core/errors"
import { pinnedOxideDeployment, type SipaIntentName } from "@obsidion/core/oxide"
import type { HeldCredential } from "@obsidion/sdk"
import {
  createProver,
  createUnresolvedSends,
  memoryBackend,
  memoryStore,
  openDatabase,
  selectVerifiedRoutes,
  service,
  unresolvedSendState,
  verifiedSipaSet,
  type DepositDisplayFacts,
  type DepositTokenOption,
  type IdentityView,
  type OperationRecord,
  type PendingRegistrationRecord,
  type QueryState,
  type RecordSet,
  type SipaDeposit,
  type UnresolvedSend,
} from "@obsidion/front-core"
import {
  COPIED_MS,
  openDepositScreenFlow,
  type DepositScreenDeps,
  type DepositScreenFlow,
  type DepositScreenInputs,
  type DepositScreenVerified,
} from "@obsidion/wallet-features/flows/deposit/depositScreenFlow"
import {
  sipaPoolDeployment,
  type MainRailAddresses,
} from "@obsidion/wallet-features/flows/deposit/sipaAddresses"
import type { VerifiedFillRun } from "@obsidion/wallet-features/flows/deposit/verifiedAddresses"
import { selectCredential } from "@obsidion/wallet-features/verified/credential"
import {
  depositScreenStart,
  type DepositScreenState,
} from "@obsidion/wallet-features/flows/deposit/depositScreenTransition"
import {
  selectDepositHold,
  selectEntry,
  selectEntrySheet,
  selectQuote,
} from "@obsidion/wallet-features/flows/deposit/depositScreenView"
import type {
  DepositAddress,
  DepositTarget,
  ShownAddress,
} from "@obsidion/wallet-features/sipa/depositTarget"
import type { SavedL1Wallet } from "@obsidion/front-core"
import type { SentDeposit } from "@obsidion/wallet-features/deposit/sentDepositRecord"
import type { L1WalletView } from "@obsidion/front-core"
import { testPlatform } from "../../support/page"
import { testQuery } from "../../support/query"

const ACCOUNT = `0x${"a1".repeat(20)}` as Hex
const OTHER = `0x${"b2".repeat(20)}` as Hex
const SAVED = { address: OTHER, name: "Savings" } as SavedL1Wallet
const SIPA = `0x${"5a".repeat(20)}` as Hex
const SHOWN: ShownAddress = { address: SIPA, name: "alice" }
const L2 = `0x${"cd".repeat(32)}`
const coin = (symbol: string, n: number): DepositTokenOption => {
  const address = `0x${n.toString(16).repeat(40)}` as Address
  return { address, symbol, decimals: 18, settlesIn: address, swapped: false }
}
const DAI = coin("DAI", 0xd)
const USDC = coin("USDC", 0xc)
const FACTS: DepositDisplayFacts = {
  fee: "0.25",
  token: DAI.settlesIn,
  sweepFeeAtomic: 25n * 10n ** 16n,
  txAmountCap: 5_000n * 10n ** 18n,
}

/** A shown address whose broadcast has not landed: the publishing limit counts it. */
const publishing = (n: number, state: "queued" | "landed" = "queued") =>
  ({
    sipaAddress: `0x${n.toString(16).padStart(40, "0")}`,
    broadcast: { kind: "deposit", source: { type: "slot" }, state, createdAt: 1, failures: 0 },
  } as SipaDeposit)

const disconnected: L1WalletView = {
  account: null,
  accounts: [],
  chainId: null,
  walletName: null,
  connecting: false,
  pickerOpen: false,
}

/** Derivations the case answers in order, over an empty pool. */
function addressSource() {
  const pending: { resolve(a: DepositAddress): void; reject(e: unknown): void }[] = []
  const depositAddress = async (_tag: string, opts?: { publishingLimit?: number }) => {
    if (opts?.publishingLimit === 0) throw new WalletError("deposit.addressesPublishing")
    return new Promise<DepositAddress>((resolve, reject) => pending.push({ resolve, reject }))
  }
  return { addresses: { depositAddress }, pending }
}

const sends = () =>
  createUnresolvedSends({ page: openDatabase(memoryBackend()), namespace: "test/" })

/** The account's claim of "alice": while it is not confirmed, nothing is handed out for it. */
const claim = (phase: PendingRegistrationRecord["phase"]) =>
  ({ tag: "alice", l2Address: L2, phase, startTime: 1 } as PendingRegistrationRecord)

type WorldOptions = Partial<DepositScreenInputs> & {
  target?: DepositTarget
  /** A demo page's fixture address for the name: SHOWN unless the case unsets it. */
  demo?: ShownAddress
  addresses?: MainRailAddresses
  verified?: DepositScreenVerified
  /** The rail's records as the screen opens. */
  records?: SipaDeposit[]
  /** Over a settled name, no user flow and no saved send unless the case says. */
  account?: Partial<Pick<DepositScreenDeps, "registrations" | "prover" | "holds">>
}

function world(
  initial: Partial<DepositScreenState> = {},
  options: WorldOptions = {},
  owing = false,
) {
  const {
    target,
    demo,
    addresses,
    verified,
    account,
    records: held,
    ...inputs
  } = {
    demo: SHOWN,
    ...options,
  }
  const shownTarget = memoryStore(target)
  const wallet = memoryStore<L1WalletView>(disconnected)
  const seconds = memoryStore(0)
  const records = memoryStore<{ records: readonly SipaDeposit[] }>({ records: held ?? [] })
  const passedAt = memoryStore<number | undefined>(undefined)
  const owed = memoryStore(owing)
  /** The quote reads the flow and the screen start, in order, for the case to answer. */
  const quoteReads: {
    token: Address
    intent: SipaIntentName
    resolve(facts: DepositDisplayFacts): void
    reject(e: unknown): void
  }[] = []
  const quotes = testQuery()<[Address, SipaIntentName], DepositDisplayFacts>("depositQuote", {
    load: (token, intent) =>
      new Promise((resolve, reject) => quoteReads.push({ token, intent, resolve, reject })),
    stale: 0,
  })
  const base = testPlatform()
  const events: [string, unknown][] = []
  const platform = {
    ...base,
    telemetry: {
      ...base.telemetry,
      event: (name: string, props?: unknown) => void events.push([name, props]),
    },
  }
  const resumed: unknown[][] = []
  const clearStart = vi.fn()
  const leave = vi.fn()
  const latest = (): DepositScreenInputs => ({
    bridgeMode: false,
    resume: (...args) => void resumed.push(args),
    clearStart,
    watching: false,
    decimals: { coin: 18, settlement: 18 },
    leave,
    ...inputs,
  })
  const flow = openDepositScreenFlow(
    {
      l1Wallet: { view: wallet.readonly },
      platform,
      clock: { now: () => seconds.get() + 500, seconds: seconds.readonly },
      initial: {
        ...depositScreenStart(undefined, { picking: "closed", token: DAI, now: 0 }),
        ...initial,
      },
      records: records.readonly,
      passedAt: passedAt.readonly,
      owed: owed.readonly,
      quotes,
      target: shownTarget.readonly,
      identity: memoryStore<IdentityView>({
        value: { handle: "alice", address: L2, claimedAt: 1 },
        loaded: true,
        failed: false,
      }).readonly,
      registrations: {
        view: memoryStore<RecordSet<PendingRegistrationRecord>>({
          records: [claim("confirmed")],
          loaded: true,
          failed: false,
        }).readonly,
      },
      sipaAddresses: addresses ?? null,
      verified,
      demoDepositAddress: demo && (() => demo),
      prover: createProver({ now: () => 0 }).state,
      holds: memoryStore<RecordSet<UnresolvedSend>>({ records: [], loaded: true, failed: false })
        .readonly,
      ...account,
    },
    latest,
  )
  const screen = new AbortController()
  flow.start(screen.signal)
  // wagmi stores a connection before the picker closes.
  const connect = (account: Hex, accounts = [account]) =>
    wallet.update((s) => ({
      ...disconnected,
      pickerOpen: s.pickerOpen,
      reopen: s.reopen,
      account,
      accounts,
      chainId: 1,
      walletName: "Rabby",
    }))
  /** The connect picker shows or closes, as the page's wallet hears of it. */
  const picker = (pickerOpen: boolean) => wallet.update((s) => ({ ...s, pickerOpen }))
  /** A pass that read `heldBalance` at the shown address. */
  const read = (heldBalance: bigint, at = 1) => {
    const record = { sipaAddress: SIPA, heldBalance: String(heldBalance), observedFrom: "1" }
    records.set({ records: [record as unknown as SipaDeposit] })
    passedAt.set(at)
  }
  return {
    wallet,
    seconds,
    records,
    shownTarget,
    passedAt,
    picker,
    resumed,
    clearStart,
    leave,
    owed,
    quoteReads,
    events,
    flow,
    screen,
    connect,
    read,
  }
}

/** The quote failures the screen reported. */
const quoteFailures = (events: [string, unknown][]) =>
  events.filter(
    ([name, props]) =>
      name === "action_failed" && (props as { action?: string }).action === "deposit:facts",
  )
const settled = () => new Promise((resolve) => setTimeout(resolve, 0))
const sent = { address: "0xsipa", txHash: "0x01" } as unknown as SentDeposit

afterEach(() => vi.useRealTimers())

describe("the deposit screen's held wallet steps", () => {
  it("carries a fund step on once the wallet the picker asked for connects", () => {
    const { flow, picker, resumed, connect } = world()
    flow.awaitConnect({ kind: "fund" })
    picker(true)
    connect(ACCOUNT)
    expect(resumed).toEqual([["fund", undefined]])
    expect(flow.state.get().waits.connect).toBeUndefined()
  })

  it("drops the step when the picker closed before a wallet connected, so a later connection opens nothing", () => {
    const { flow, picker, resumed, connect } = world()
    flow.awaitConnect({ kind: "bridge" })
    picker(true)
    picker(false)
    expect(flow.state.get().waits.connect).toBeDefined()
    connect(ACCOUNT)
    expect(resumed).toEqual([])
    expect(flow.state.get().waits.connect).toBeUndefined()
  })

  it("carries a fund step on when the connect the picker started lands after the picker closed", () => {
    const { flow, picker, wallet, resumed, connect } = world()
    flow.awaitConnect({ kind: "fund" })
    picker(true)
    wallet.update((s) => ({ ...s, connecting: true }))
    picker(false)
    connect(ACCOUNT)
    expect(resumed).toEqual([["fund", undefined]])
  })

  it("carries a fund step on when the wallet's next change starts a network switch", () => {
    const { flow, wallet, resumed, connect } = world()
    connect(ACCOUNT)
    // Clicked from a render that had not seen the wallet connect yet.
    flow.awaitConnect({ kind: "fund" })
    // The view counts a switch as a connect in progress.
    wallet.update((s) => ({ ...s, connecting: true }))
    expect(resumed).toEqual([["fund", undefined]])
  })

  it("lands a wallet that connects while `connectAnother` still asks for the picker", () => {
    const { flow, wallet, resumed } = world()
    flow.awaitConnect({ kind: "pick" })
    wallet.set({ ...disconnected, pickerOpen: true, reopen: 1 })
    wallet.set({
      ...disconnected,
      pickerOpen: true,
      reopen: 1,
      account: ACCOUNT,
      accounts: [ACCOUNT],
    })
    expect(resumed).toEqual([["pick", undefined]])
  })

  it("carries a saved account's step on once the wallet grants it, and drops it on a disconnect", () => {
    const { flow, resumed, connect, wallet } = world()
    connect(ACCOUNT)
    flow.awaitAccount({ kind: "bridge", saved: SAVED })
    connect(ACCOUNT, [ACCOUNT, OTHER])
    expect(resumed).toEqual([["bridge", SAVED]])

    flow.awaitAccount({ kind: "fund", saved: { ...SAVED, address: `0x${"c3".repeat(20)}` } })
    wallet.set(disconnected)
    expect(flow.state.get().waits.account).toBeUndefined()
    expect(resumed).toHaveLength(1)
  })

  it("drops a saved account's step when the picker closes with no wallet connected", () => {
    const { flow, picker, wallet, connect } = world()
    connect(ACCOUNT)
    flow.awaitAccount({ kind: "bridge", saved: SAVED })
    // `connectAnother` dropped the wallet and asked for the picker.
    wallet.set({ ...disconnected, pickerOpen: true, reopen: 1 })
    picker(true)
    expect(flow.state.get().waits.account).toBeDefined()
    picker(false)
    expect(flow.state.get().waits.account).toBeUndefined()
  })

  it("stops following the wallet once the screen goes", () => {
    const { flow, picker, resumed, connect, screen } = world()
    flow.awaitConnect({ kind: "fund" })
    screen.abort()
    picker(true)
    connect(ACCOUNT)
    expect(resumed).toEqual([])
  })

  it("opens the deposit modal for each router start until the user acts on it", () => {
    const { flow, clearStart } = world({}, { startKey: "k1" })
    expect(selectEntry(flow.state.get(), "k1")).toEqual({})
    flow.close()
    expect(clearStart).toHaveBeenCalledOnce()
    expect(selectEntry(flow.state.get(), "k1")).toBeUndefined()
    // Deposit pressed again while the screen shows.
    expect(selectEntry(flow.state.get(), "k2")).toEqual({})
  })
})

describe("the deposit screen's quote", () => {
  it("reports each failed read once while the screen shows, and shows a retry as pending", async () => {
    const { flow, quoteReads, events, screen } = world()
    expect(quoteReads.map((r) => [r.token, r.intent])).toEqual([[DAI.settlesIn, "deposit"]])
    quoteReads[0]!.reject(new Error("rpc down"))
    await settled()
    expect(quoteFailures(events)).toHaveLength(1)
    expect(selectQuote(flow.quote().get())).toEqual({ pending: false, failed: true })

    flow.quote().refresh()
    expect(selectQuote(flow.quote().get())).toEqual({ pending: true, failed: false })
    quoteReads[1]!.reject(new Error("rpc down"))
    await settled()
    expect(quoteFailures(events)).toHaveLength(2)

    screen.abort()
    flow.quote().refresh()
    quoteReads[2]!.reject(new Error("rpc down"))
    await settled()
    expect(quoteFailures(events)).toHaveLength(2)
  })

  it("shows a failed read again as failed, not the quote it kept", async () => {
    const { flow, quoteReads } = world()
    quoteReads[0]!.resolve(FACTS)
    await settled()
    expect(selectQuote(flow.quote().get())).toEqual({ facts: FACTS, pending: false, failed: false })
    flow.quote().refresh()
    quoteReads[1]!.reject(new Error("rpc down"))
    await settled()
    expect(selectQuote(flow.quote().get())).toEqual({ pending: false, failed: true })
  })

  it("follows the coin picked and the registration owed, and drops a failure from the coin it left", async () => {
    const { flow, quoteReads, events, owed } = world()
    flow.pickToken(USDC)
    quoteReads[0]!.reject(new Error("rpc down"))
    await settled()
    expect(quoteFailures(events)).toHaveLength(0)

    owed.set(true)
    expect(quoteReads.map((r) => [r.token, r.intent])).toEqual([
      [DAI.settlesIn, "deposit"],
      [USDC.settlesIn, "deposit"],
      [USDC.settlesIn, "registration"],
    ])
    quoteReads[2]!.reject(new Error("rpc down"))
    await settled()
    expect(quoteFailures(events)).toHaveLength(1)
  })
})

describe("the deposit modal's sheet", () => {
  it("shows the account switch over the sheet it was asked from, and the sheet once granted", () => {
    const { flow, connect } = world()
    connect(ACCOUNT)
    flow.open({ kind: "fund" })
    flow.awaitAccount({ kind: "fund", saved: SAVED })
    const wallet = { account: ACCOUNT, accounts: [ACCOUNT] }
    expect(selectEntrySheet(flow.state.get(), wallet)?.kind).toBe("switch")
    expect(
      selectEntrySheet(flow.state.get(), { account: ACCOUNT, accounts: [ACCOUNT, OTHER] })?.kind,
    ).toBe("fund")
  })

  it("follows the sender a modal from a saved wallet changes to, and drops it for another account", () => {
    const { flow } = world()
    flow.entry({ intent: "wallet", saved: { address: ACCOUNT, name: "Main" } as SavedL1Wallet })
    flow.sender(SAVED)
    expect(flow.state.get().entry).toEqual({ intent: "wallet", saved: SAVED })
    flow.sender(undefined)
    expect(flow.state.get().entry).toEqual({ intent: "wallet", saved: undefined })
  })

  it("opens nothing when the sender changes with no modal open", () => {
    const { flow } = world()
    flow.sender(SAVED)
    expect(flow.state.get().entry).toBeUndefined()
  })

  it("shows a sent deposit over everything, and one close event closes the modal and its sheets", () => {
    const { flow } = world()
    flow.entry({ intent: "wallet" })
    flow.carry({ amount: "20", side: "from" })
    flow.open({ kind: "sent", deposit: sent, at: 1 })
    flow.awaitAccount({ kind: "fund", saved: SAVED })
    expect(selectEntrySheet(flow.state.get(), { account: ACCOUNT, accounts: [ACCOUNT] })).toEqual({
      kind: "sent",
      deposit: sent,
      at: 1,
    })
    flow.close()
    const s = flow.state.get()
    expect([s.entry, s.sheet, s.carried, s.waits.account]).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ])
  })

  it("waits for funds on the first second after the copied note has shown, unless the user went back to the address", async () => {
    const { flow, seconds } = world()
    flow.coin("DAI")
    flow.copied()
    expect(flow.state.get().copied).toBe(true)
    // Copied half a second into a tick: the note outlasts the tick that ends short of it.
    seconds.set(COPIED_MS)
    await settled()
    expect(flow.state.get()).toMatchObject({ copied: true, awaiting: false })
    seconds.set(COPIED_MS + 1_000)
    await settled()
    expect(flow.state.get()).toMatchObject({ copied: false, awaiting: true })

    flow.showAddress()
    flow.copied()
    flow.shut("address")
    expect(flow.state.get().copied).toBe(false)
    seconds.set(10_000)
    await settled()
    expect(flow.state.get().awaiting).toBe(false)
  })

  it("starts no copied note for a copy that settles after the screen has gone", async () => {
    const { flow, seconds, screen } = world()
    flow.coin("DAI")
    screen.abort()
    const gone = flow.state.get()
    flow.copied()
    seconds.set(COPIED_MS + 1_000)
    await settled()
    expect(flow.state.get()).toBe(gone)
  })

  it("shows the copied note when the address is copied again while the sheet waits", async () => {
    const { flow, seconds } = world({ sheetCoin: "DAI", awaiting: true })
    flow.coin("DAI")
    flow.copied()
    expect(flow.state.get()).toMatchObject({ copied: true, awaiting: true })
    seconds.set(COPIED_MS + 1_000)
    await settled()
    expect(flow.state.get()).toMatchObject({ copied: false, awaiting: true })
  })

  it("reopens the last coin's sheet where it was; another coin starts at its address", () => {
    const { flow } = world({ lastReadAt: 100, sheetCoin: "DAI", awaiting: true })
    flow.coin("DAI")
    expect(flow.state.get()).toMatchObject({ lastReadAt: 100, awaiting: true })
    flow.coin("USDC")
    expect(flow.state.get()).toMatchObject({
      lastReadAt: undefined,
      awaiting: false,
      sheetCoin: "USDC",
    })
  })

  it("closes an address sheet with nothing to show and nothing coming", async () => {
    const { addresses, pending } = addressSource()
    const handing = world({}, { demo: undefined, addresses })
    handing.flow.coin("DAI")
    expect(handing.flow.state.get().sheet).toEqual({ kind: "address" })
    await vi.waitFor(() => expect(pending).toHaveLength(1))
    pending[0]!.reject(new WalletError("unknown"))
    await vi.waitFor(() => expect(handing.flow.state.get().sheet).toBeUndefined())

    // No address can be handed out yet, so the sheet that asked for one closes at once.
    const blocked = world({}, { demo: undefined })
    blocked.flow.coin("DAI")
    expect(blocked.flow.state.get().sheet).toBeUndefined()

    // A start that holds the address back keeps its sheet.
    const held = world(
      { sheet: { kind: "address" }, start: { address: "creating" } },
      {
        demo: undefined,
      },
    )
    expect(held.flow.state.get().sheet).toEqual({ kind: "address" })
  })

  it("keeps the address sheet open when the publishing limit frees, and hands out its address", async () => {
    const pending: ((a: DepositAddress) => void)[] = []
    let refuse = true
    const depositAddress = async (_tag: string, opts?: { publishingLimit?: number }) => {
      if (refuse || opts?.publishingLimit === 0)
        throw new WalletError("deposit.addressesPublishing")
      return new Promise<DepositAddress>((resolve) => pending.push(resolve))
    }
    const { flow, records } = world({}, { demo: undefined, addresses: { depositAddress } })
    records.set({ records: [publishing(1), publishing(2)] })
    flow.coin("DAI")
    await vi.waitFor(() => expect(flow.handOut.state.get().capped).toBe(true))
    expect(flow.state.get().sheet).toEqual({ kind: "address" })

    refuse = false
    records.set({ records: [publishing(1, "landed"), publishing(2)] })
    expect(flow.state.get().sheet).toEqual({ kind: "address" })
    await vi.waitFor(() => expect(pending).toHaveLength(1))
    pending[0]!({ address: SIPA, name: "alice", source: "derived" } as DepositAddress)
    await vi.waitFor(() => expect(flow.handOut.state.get().address?.address).toBe(SIPA))
    expect(flow.state.get().sheet).toEqual({ kind: "address" })
  })
})

describe("the funds the watched address shows", () => {
  it("keeps the first funds a pass reads at the watched address, and a read clears a failed check", () => {
    const { flow, read } = world({}, { watching: true })
    flow.readFailed()
    read(0n)
    expect(flow.state.get()).toMatchObject({ readError: false, funded: undefined })
    read(7n, 2)
    read(9n, 3)
    expect(flow.state.get().funded).toBe(7n)
  })

  it("keeps funds a pass already read once the fund sheet closes over the address", () => {
    const { flow, read } = world({}, { watching: true })
    flow.open({ kind: "fund" })
    read(7n)
    expect(flow.state.get().funded).toBeUndefined()
    flow.shut("fund")
    expect(flow.state.get().funded).toBe(7n)
  })

  it("keeps a failed check until a pass lands or the watched address changes", () => {
    const { flow, read } = world({}, { watching: true })
    read(0n)
    flow.readFailed()
    flow.pick("coin")
    expect(flow.state.get().readError).toBe(true)
    flow.open({ kind: "fund" })
    flow.shut("fund")
    expect(flow.state.get().readError).toBe(false)
    flow.readFailed()
    read(0n, 2)
    expect(flow.state.get().readError).toBe(false)
  })

  it("reads funds only once a pass of this page has run, and only at the watched address", () => {
    const unwatched = world()
    unwatched.read(7n)
    expect(unwatched.flow.state.get().funded).toBeUndefined()

    // Funds an earlier page saw wait for this page's first pass.
    const { flow, records, passedAt } = world({}, { watching: true })
    const saved = { sipaAddress: SIPA, heldBalance: "7", observedFrom: "1" }
    records.set({ records: [saved as unknown as SipaDeposit] })
    expect(flow.state.get().funded).toBeUndefined()
    passedAt.set(1)
    expect(flow.state.get().funded).toBe(7n)
  })

  const fee = 5n * 10n ** 17n
  const target = (floor?: bigint): DepositTarget => ({
    kind: "registration",
    address: SHOWN,
    fee,
    floor,
  })
  it.each([
    { coin: 18, floor: fee + 1n, short: fee, enough: fee + 1n, funded: fee + 1n },
    // In a 6-decimal coin the floor rounds up, so a fee-only balance still waits.
    { coin: 6, floor: fee + 1n, short: fee, enough: fee + 10n ** 12n, funded: 500_001n },
  ])("waits at a target's address until its floor ($coin decimals)", (c) => {
    const { flow, read } = world(
      {},
      { watching: true, target: target(c.floor), decimals: { coin: c.coin, settlement: 18 } },
    )
    read(c.short)
    expect(flow.state.get().funded).toBeUndefined()
    read(c.enough, 2)
    expect(flow.state.get().funded).toBe(c.funded)
  })

  it("opens no fund sheet over a withheld target until its broadcast lands", () => {
    const withheld: DepositTarget = { kind: "registration", address: { ...SHOWN, withheld: true } }
    const { flow, shownTarget } = world({}, { target: withheld })
    flow.open({ kind: "fund" })
    expect(flow.state.get().sheet).toBeUndefined()
    shownTarget.set({ ...withheld, address: { ...SHOWN, withheld: false } })
    flow.open({ kind: "fund" })
    expect(flow.state.get().sheet).toEqual({ kind: "fund" })
  })

  it("spots nothing at a target whose floor is not known yet", () => {
    const { flow, read } = world({}, { watching: true, target: target() })
    read(10n ** 18n)
    expect(flow.state.get().funded).toBeUndefined()
  })
})

describe("the owed registration", () => {
  it("leaves once the registration's funds land, and never for a screen that owed nothing", () => {
    const owing = world({}, {}, true)
    owing.owed.set(false)
    owing.owed.set(false)
    expect(owing.leave).toHaveBeenCalledOnce()

    const plain = world()
    plain.owed.set(true)
    expect(plain.leave).not.toHaveBeenCalled()
    plain.owed.set(false)
    expect(plain.leave).toHaveBeenCalledOnce()
  })
})

describe("the pool read on open", () => {
  /**
   * The account's addresses in the real order, each step waiting for the case. An ask reads the
   * pool: `pooled` hands an address out, `empty` finds none. With none, limit 0 is refused, and a
   * higher limit waits for the wallet, then derives.
   */
  function askedSource(wallet?: { ready(signal?: AbortSignal): Promise<unknown> }) {
    type Ask = { limit?: number; pooled(a: DepositAddress): void; empty(): void }
    type Derive = { resolve(a: DepositAddress): void; reject(e: unknown): void }
    const asks: Ask[] = []
    const derives: Derive[] = []
    const depositAddress = async (
      _tag: string,
      opts?: { publishingLimit?: number; signal?: AbortSignal },
    ) => {
      const pooled = await new Promise<DepositAddress | undefined>((resolve) =>
        asks.push({
          limit: opts?.publishingLimit,
          pooled: resolve,
          empty: () => resolve(undefined),
        }),
      )
      if (pooled) return pooled
      if (opts?.publishingLimit === 0) throw new WalletError("deposit.addressesPublishing")
      await wallet?.ready(opts?.signal)
      return new Promise<DepositAddress>((resolve, reject) => derives.push({ resolve, reject }))
    }
    return { addresses: { depositAddress }, asks, derives }
  }
  /** The most the hand-out in flight may derive: 0 while the pool is read. */
  const reading = (flow: DepositScreenFlow) => flow.handOut.state.get().running?.limit
  /** A service the case builds, and builds again on `retry()`. */
  function laterService(name: string) {
    const builds: (() => void)[] = []
    const later = service(
      name,
      { from: [], retry: "manual" },
      () => new Promise<object>((resolve) => builds.push(() => resolve({}))),
    )
    return { service: later, build: () => builds.at(-1)?.() }
  }

  it("reads the pool once on open, and the coin row asked meanwhile takes the address it holds", async () => {
    const { addresses, asks } = askedSource()
    const { flow } = world({}, { demo: undefined, addresses })
    await vi.waitFor(() => expect(reading(flow)).toBe(0))
    flow.coin("DAI")
    asks[0]!.pooled({ address: SIPA, name: "alice", source: "pool" })
    await vi.waitFor(() => expect(flow.handOut.state.get().address?.address).toBe(SIPA))
    expect(flow.state.get().sheet).toEqual({ kind: "address" })
    expect(asks).toHaveLength(1)
  })

  it("reads an empty pool once: changes under the same account and source read nothing again", async () => {
    const { addresses, asks } = askedSource()
    const { flow, records, passedAt } = world({}, { demo: undefined, addresses })
    await vi.waitFor(() => expect(asks).toHaveLength(1))
    asks[0]!.empty()
    await vi.waitFor(() => expect(reading(flow)).toBeUndefined())
    records.set({ records: [] })
    passedAt.set(1)
    flow.pick("coin")
    expect(reading(flow)).toBeUndefined()
  })

  type World = ReturnType<typeof world>
  interface Hold {
    holds: string
    initial?: Partial<DepositScreenState>
    /** The world the hold opens over, and what lifts it. */
    open(): Promise<{ options: WorldOptions; lift(w: World): unknown }>
  }
  it.each<Hold>([
    {
      holds: "a user flow runs",
      async open() {
        const prover = createProver({ now: () => 0 })
        let end = () => {}
        void prover.runUserFlow(() => new Promise<void>((resolve) => (end = resolve)))
        return { options: { account: { prover: prover.state } }, lift: () => end() }
      },
    },
    {
      holds: "a saved send may still land",
      async open() {
        const holds = sends()
        await holds.apply({ type: "held", send: { address: "0xsipa", at: 1 } })
        return {
          options: { account: { holds: holds.view } },
          lift: () => holds.apply({ type: "cleared" }),
        }
      },
    },
    {
      holds: "the saved sends are still loading",
      async open() {
        const holds = memoryStore<RecordSet<UnresolvedSend>>({
          records: [],
          loaded: false,
          failed: false,
        })
        return {
          options: { account: { holds: holds.readonly } },
          lift: () => holds.set({ ...holds.get(), loaded: true }),
        }
      },
    },
    {
      holds: "the registration's address shows",
      async open() {
        const target: DepositTarget = { kind: "registration", address: SHOWN }
        return { options: { target }, lift: (w) => w.shownTarget.set(undefined) }
      },
    },
    {
      holds: "a sent deposit's detail is open",
      initial: { sheet: { kind: "sent", deposit: sent, at: 1 } },
      async open() {
        return { options: {}, lift: (w) => w.flow.shut("sent") }
      },
    },
  ])("reads nothing while $holds, and reads once it lifts", async (c) => {
    const { addresses } = askedSource()
    const { options, lift } = await c.open()
    const w = world(c.initial, { demo: undefined, addresses, ...options })
    await settled()
    expect(reading(w.flow)).toBeUndefined()
    await lift(w)
    await vi.waitFor(() => expect(reading(w.flow)).toBe(0))
  })

  it("reads once the name's claim is confirmed", async () => {
    const { addresses } = askedSource()
    const view = memoryStore<RecordSet<PendingRegistrationRecord>>({
      records: [claim("awaiting_deposit")],
      loaded: true,
      failed: false,
    })
    const account = { registrations: { view: view.readonly } }
    const { flow } = world({}, { demo: undefined, addresses, account })
    await settled()
    expect(reading(flow)).toBeUndefined()
    view.set({ ...view.get(), records: [claim("confirmed")] })
    await vi.waitFor(() => expect(reading(flow)).toBe(0))
  })

  it("shows a pooled address on open while the wallet builds, publishing until its proof lands", async () => {
    const wallet = laterService("wallet")
    const { addresses, asks, derives } = askedSource(wallet.service)
    const { flow } = world({}, { demo: undefined, addresses })
    await vi.waitFor(() => expect(reading(flow)).toBe(0))
    let land = () => {}
    const publish = () => new Promise<void>((resolve) => (land = resolve))
    asks[0]!.pooled({ address: SIPA, name: "alice", source: "filling", publish })
    await vi.waitFor(() =>
      expect(flow.handOut.state.get().address).toMatchObject({ address: SIPA, publishing: true }),
    )
    expect(derives).toHaveLength(0)
    land()
    await vi.waitFor(() => expect(flow.handOut.state.get().address?.publishing).toBe(false))
  })

  it("reads the pool on open while the wallet's build has failed, and a press reports the failure", async () => {
    const wallet = service("wallet", { from: [], retry: "manual" }, async () => {
      throw new WalletError("unknown")
    })
    const { addresses, asks } = askedSource(wallet)
    const { flow, events } = world({}, { demo: undefined, addresses })
    await vi.waitFor(() => expect(reading(flow)).toBe(0))
    asks[0]!.empty()
    await vi.waitFor(() => expect(reading(flow)).toBeUndefined())
    flow.coin("DAI")
    await vi.waitFor(() => expect(asks).toHaveLength(2))
    asks[1]!.empty()
    await vi.waitFor(() => expect(flow.handOut.state.get().failed).toBe(true))
    expect(events.map(([name]) => name)).toContain("address_resolve_failed")
  })

  it("waits for the wallet on a press with an empty pool while it builds, instead of refusing", async () => {
    const wallet = laterService("wallet")
    const { addresses, asks, derives } = askedSource(wallet.service)
    const { flow } = world({}, { demo: undefined, addresses })
    await vi.waitFor(() => expect(asks).toHaveLength(1))
    asks[0]!.empty()
    await vi.waitFor(() => expect(reading(flow)).toBeUndefined())
    flow.coin("DAI")
    await vi.waitFor(() => expect(asks).toHaveLength(2))
    expect(asks[1]!.limit).toBeGreaterThan(0)
    asks[1]!.empty()
    await settled()
    expect(derives).toHaveLength(0)
    expect(flow.state.get().sheet).toEqual({ kind: "address" })
    wallet.build()
    await vi.waitFor(() => expect(derives).toHaveLength(1))
    expect(flow.state.get().sheet).toEqual({ kind: "address" })
  })

  it("shows a pooled address on a press at once while the wallet builds", async () => {
    const wallet = laterService("wallet")
    const { addresses, asks, derives } = askedSource(wallet.service)
    const { flow } = world({}, { demo: undefined, addresses })
    await vi.waitFor(() => expect(asks).toHaveLength(1))
    asks[0]!.empty()
    await vi.waitFor(() => expect(reading(flow)).toBeUndefined())
    flow.coin("DAI")
    await vi.waitFor(() => expect(asks).toHaveLength(2))
    asks[1]!.pooled({ address: SIPA, name: "alice", source: "pool" })
    await vi.waitFor(() => expect(flow.handOut.state.get().address?.address).toBe(SIPA))
    expect(flow.state.get().sheet).toEqual({ kind: "address" })
    expect(derives).toHaveLength(0)
  })

  it("keeps a coin's address sheet open when the open's read finds an empty pool, and hands out", async () => {
    const { addresses, asks, derives } = askedSource()
    const { flow } = world({}, { demo: undefined, addresses })
    await vi.waitFor(() => expect(reading(flow)).toBe(0))
    flow.coin("DAI")
    asks[0]!.empty()
    await vi.waitFor(() => expect(asks).toHaveLength(2))
    expect(flow.state.get().sheet).toEqual({ kind: "address" })
    asks[1]!.empty()
    await vi.waitFor(() => expect(derives).toHaveLength(1))
    derives[0]!.resolve({ address: SIPA, name: "alice", source: "derived" })
    await vi.waitFor(() => expect(flow.handOut.state.get().address?.address).toBe(SIPA))
    expect(flow.state.get().sheet).toEqual({ kind: "address" })
  })
})

describe("the deposit screen's rail", () => {
  const FEATURE = "fea-verified"
  const PORTAL = `0x${"a9".repeat(20)}`
  const PROFILE = { oxide: { verified: FEATURE }, domain: "zk.money" }
  /** A deployment whose DAI bridge takes verified deposits. */
  const DEPLOYMENT = pinnedOxideDeployment(
    {
      schemaVersion: "5",
      deployments: [
        {
          label: "sandbox",
          deployedAt: "2026-12-01T00:00:00.000Z",
          updatedAt: "2026-12-01T00:00:00.000Z",
          chainId: "31337",
          rollupVersion: "1",
          enclaveUrl: "http://localhost:5071/rpc",
          forwardingTable: `0x${"fb".repeat(20)}`,
          bridges: [
            {
              key: "dai",
              bridgeId: "brg-dai",
              token: DAI.address,
              portal: PORTAL,
              l2Token: `0x${"d0".repeat(32)}`,
              verification: {
                depositAuth: `0x${"d1".repeat(32)}`,
                credentials: `0x${"c1".repeat(32)}`,
                policyId: 0,
                tier: 1,
                depositLimit: "50000000000000000000000",
              },
            },
          ],
          features: {
            [FEATURE]: {
              project: "verified",
              bridges: { dai: "brg-dai" },
              contracts: {
                depositSIPAFactory: `0x${"5f".repeat(20)}`,
                depositSIPAFactoryImplementation: `0x${"5e".repeat(20)}`,
              },
            },
          },
        },
      ],
    },
    { portal: PORTAL },
  )
  const ROUTES = selectVerifiedRoutes(DEPLOYMENT.deployment, PROFILE)!
  const VERIFIED = `0x${"e1".repeat(20)}` as Hex
  const PLAIN = `0x${"e2".repeat(20)}` as Hex
  const deadline = Math.floor(Date.now() / 1000) + 5 * 86_400
  const VALID: HeldCredential = { validUntil: deadline + 30 * 86_400 }
  /** The account's pooled verified address, its authorization sent or its broadcast landed. */
  const pooled = (step: "authorizing" | "ready") =>
    ({
      sipaAddress: VERIFIED,
      recipientL2Address: L2,
      amount: "0",
      phase: "resolved",
      startTime: 1,
      slot: {
        day: Math.floor(Date.now() / 86_400_000),
        nonce: 1,
        deployment: sipaPoolDeployment(verifiedSipaSet(ROUTES.bridge.tuple, ROUTES)),
      },
      verified: {
        authorizations: [
          {
            operationId: "authorize",
            deadline,
            maxAmount: "1000",
            ...(step === "ready" && {
              authorized: true,
              log: { operationId: "log", landed: true },
            }),
          },
        ],
      },
    } as unknown as SipaDeposit)
  const ready = <T>(value: T): QueryState<T> => ({ status: "ready", value, refreshing: false })

  /** The verified rail's reads as the case sets them: a valid credential and a fill that is done. */
  function verifiedRail() {
    const credential = memoryStore<QueryState<HeldCredential | null>>(ready(VALID))
    const fill = memoryStore<VerifiedFillRun | undefined>({ since: 0, state: "done" })
    const wallClock = memoryStore(Date.now())
    const depositAddress = vi.fn(
      async (): Promise<DepositAddress | null> => ({
        address: VERIFIED,
        name: "alice",
        source: "pool",
      }),
    )
    const verified: DepositScreenVerified = {
      addresses: { depositAddress },
      deployment: memoryStore(ready(DEPLOYMENT)).readonly,
      profile: PROFILE,
      credential: credential.readonly,
      standing: selectCredential,
      since: memoryStore(0).readonly,
      fill: fill.readonly,
      operations: memoryStore<RecordSet<OperationRecord>>({
        records: [],
        loaded: true,
        failed: false,
      }).readonly,
      wallClock: wallClock.readonly,
    }
    return { verified, credential, fill, wallClock, depositAddress }
  }
  /** A main rail whose pool holds PLAIN. */
  const plainPool = () => ({
    depositAddress: vi.fn(
      async (): Promise<DepositAddress> => ({ address: PLAIN, name: "alice", source: "pool" }),
    ),
  })
  const shownAddress = (flow: DepositScreenFlow) => flow.handOut.state.get().address?.address

  it("hands out the verified address once it is ready, and a plain one when none is prepared", async () => {
    const rail = verifiedRail()
    const addresses = plainPool()
    const preparing = world(
      {},
      { demo: undefined, addresses, verified: rail.verified, records: [pooled("authorizing")] },
    )
    preparing.flow.coin("DAI")
    await settled()
    expect(preparing.flow.state.get().sheet).toEqual({ kind: "address" })
    expect(shownAddress(preparing.flow)).toBeUndefined()

    preparing.records.set({ records: [pooled("ready")] })
    await vi.waitFor(() => expect(shownAddress(preparing.flow)).toBe(VERIFIED))
    expect(addresses.depositAddress).not.toHaveBeenCalled()

    const none = world(
      {},
      { demo: undefined, addresses: plainPool(), verified: verifiedRail().verified },
    )
    none.flow.coin("DAI")
    await vi.waitFor(() => expect(shownAddress(none.flow)).toBe(PLAIN))
  })

  it("never swaps a shown address when the rail turns", async () => {
    const rail = verifiedRail()
    const { flow, records } = world(
      {},
      { demo: undefined, addresses: plainPool(), verified: rail.verified },
    )
    flow.coin("DAI")
    await vi.waitFor(() => expect(shownAddress(flow)).toBe(PLAIN))

    records.set({ records: [pooled("ready")] })
    await settled()

    expect(flow.rail.get()).toMatchObject({ kind: "verified", ready: { kind: "ready" } })
    expect(shownAddress(flow)).toBe(PLAIN)
    expect(rail.depositAddress).not.toHaveBeenCalled()
  })

  it("hands out a plain address once a fill it waited on ends with nothing to offer", async () => {
    const rail = verifiedRail()
    rail.fill.set({ since: 0, state: "running" })
    const { flow } = world({}, { demo: undefined, addresses: plainPool(), verified: rail.verified })
    flow.coin("DAI")
    await settled()
    expect(flow.state.get().sheet).toEqual({ kind: "address" })
    expect(shownAddress(flow)).toBeUndefined()

    rail.fill.set({ since: 0, state: "done" })

    await vi.waitFor(() => expect(shownAddress(flow)).toBe(PLAIN))
  })

  it("hands out nothing while the credential is unread, then the verified address over the plain pool's", async () => {
    const rail = verifiedRail()
    rail.credential.set({ status: "pending", refreshing: false })
    const addresses = plainPool()
    const { flow } = world(
      {},
      { demo: undefined, addresses, verified: rail.verified, records: [pooled("ready")] },
    )
    flow.coin("DAI")
    await settled()
    expect(shownAddress(flow)).toBeUndefined()
    expect(addresses.depositAddress).not.toHaveBeenCalled()

    rail.credential.set(ready(VALID))

    await vi.waitFor(() => expect(shownAddress(flow)).toBe(VERIFIED))
    expect(addresses.depositAddress).not.toHaveBeenCalled()
  })

  it.each(["fund", "bridge"] as const)(
    "opens no %s sheet over a shown verified address once its deadline passes",
    async (kind) => {
      const rail = verifiedRail()
      const { flow, seconds } = world(
        {},
        { demo: undefined, verified: rail.verified, records: [pooled("ready")] },
      )
      flow.coin("DAI")
      await vi.waitFor(() => expect(shownAddress(flow)).toBe(VERIFIED))
      flow.open({ kind })
      expect(flow.state.get().sheet).toEqual({ kind })
      flow.coin("DAI")

      seconds.set(deadline * 1000)
      flow.open({ kind })

      expect(flow.state.get().sheet).toEqual({ kind: "address" })
      expect(shownAddress(flow)).toBe(VERIFIED)
    },
  )

  it("hands out the next address over a shown verified one only once its deadline passes", async () => {
    const rail = verifiedRail()
    const { flow, seconds } = world(
      {},
      {
        demo: undefined,
        addresses: plainPool(),
        verified: rail.verified,
        records: [pooled("ready")],
      },
    )
    flow.coin("DAI")
    await vi.waitFor(() => expect(shownAddress(flow)).toBe(VERIFIED))
    flow.nextAddress()
    await settled()
    expect(shownAddress(flow)).toBe(VERIFIED)

    seconds.set(deadline * 1000)
    rail.wallClock.set(deadline * 1000)
    flow.nextAddress()

    await vi.waitFor(() => expect(shownAddress(flow)).toBe(PLAIN))
    expect(flow.state.get().sheet).toEqual({ kind: "address" })
  })
})

describe("what holds new funding", () => {
  const record = (sipaAddress: string, phase: SipaDeposit["phase"]) =>
    ({ sipaAddress, phase, heldBalance: "1" } as unknown as SipaDeposit)

  it("holds on a saved send until funds reach its address, and shows that deposit until closed", async () => {
    const holds = sends()
    await holds.ready
    await holds.apply({ type: "held", send: { address: "0xsipa", at: 1 } })
    const saved = unresolvedSendState(holds.view.get())
    const empty = { held: undefined, closedArrival: undefined }
    expect(selectDepositHold(empty, saved, []).hold.status).toBe("held")

    const funded = [record("0xsipa", "funded")]
    expect(selectDepositHold(empty, saved, funded)).toMatchObject({
      hold: { status: "none" },
      arrived: { sipaAddress: "0xsipa" },
    })
    expect(selectDepositHold({ ...empty, closedArrival: "0xsipa" }, saved, funded).arrived).toBe(
      undefined,
    )
  })

  it("holds this page on a send reported unresolved even when its saved hold is gone", () => {
    const held = { id: "send" as const, address: "0xsipa", at: 1 }
    expect(selectDepositHold({ held }, { status: "none" }, []).hold).toEqual({
      status: "held",
      send: held,
    })
  })
})
