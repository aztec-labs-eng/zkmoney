// The engine over fakes of the wallet it boots and the account it opens, as the app hears it.
import { createPace } from "@obsidion/core/cadence"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  balanceScope,
  createBalanceStore,
  createCatchUp,
  createMilestones,
  createOperations,
  createProver,
  memoryBackend,
  memoryStore,
  openDatabase,
  queries,
  task,
  type AccountKeys,
  type CatchUp,
  type Database,
  type DepositTokens,
  type ReadonlyStore,
} from "@obsidion/front-core"
import { expect, vi } from "vitest"
import type { AccountActivity } from "../src/app/activity"
import { mainFigure } from "../src/app/balance"
import type { DepositReads } from "../src/app/deposit"
import type { AccountSipa, HeldAddressState } from "../src/app/sipa"
import {
  createEngine,
  type BootedWallet,
  type EngineDeps,
  type FoundAccount,
  type OpenedAccount,
} from "../src/app/engine"
import { createLifecycle } from "../src/app/lifecycle"
import { createPasskey } from "../src/app/passkeyCreation"
import { serve, type PageEntry } from "../src/app/serve"
import type {
  AppEvent,
  EngineActivity,
  EngineContacts,
  EngineRegistration,
  EngineState,
  PasskeyAssertion,
} from "../src/protocol"

export const ROLLUP = "0xa85233c63b9ee964add6f2cffe00fd84eb32338f"
export const BLOCK = 42
export const ADDRESS = `0x${"1f".repeat(32)}`
/** More base units than a JSON number holds. */
export const ATOMIC = 2n ** 64n + 1n
export const DAI = { atomic: ATOMIC.toString(), decimals: 18, symbol: "DAI" }
/** A figure read at this launch, with no boot sync open. */
export const SETTLED = { syncing: false, progress: null, updating: false }
const NETWORK = "sandbox"
const COMPLETE_ADDRESS = `0x${"2b".repeat(32)}`
export const TOKEN = `0x${"3c".repeat(32)}`
export const SCOPE = balanceScope(NETWORK, COMPLETE_ADDRESS)
export const ASSERTION: PasskeyAssertion = {
  credentialId: "id",
  authenticatorData: "00",
  clientDataJSON: "7b7d",
  signature: "30",
}
export const SIGN_IN = JSON.stringify(ASSERTION)

export const SENT = { txHash: "0x01" }
export const PAYLINK = { txHash: "0x02", url: "https://wallet.test/link#a" }
export const REQUEST_LINK = { url: "https://wallet.test/pay/ada#b" }
export const ASKS = { standard: 5n, earned_tag: 1n }
/** The claim server reserved the tag, and the account owes the deposit that registers it. */
export const PENDING = {
  kind: "pending",
  oxideAccount: "0x00000000000000000000000000000000000000a1",
} as const

export const NOTHING_YET: EngineActivity = { items: [], complete: true }
export const NOBODY: EngineContacts = { all: [], recent: [], complete: true }

export const activity = (
  list: ReadonlyStore<EngineActivity>,
  scan: () => unknown = () => {},
  sweep = () => {},
): AccountActivity => ({
  scan: async () => (await scan(), true),
  refreshBalance: async () => void (await scan()),
  links: () => ({ rescan: () => Promise.resolve(true), reconcile: async () => sweep() }),
  list,
  transactions: memoryStore({ records: [], loaded: true, failed: false }).readonly,
})

export const DAI_COIN = {
  address: "0x6B175474E89094C44Da98b954EedeAC495271d0F",
  symbol: "DAI",
  decimals: 18,
  settlesIn: "0x6B175474E89094C44Da98b954EedeAC495271d0F",
  swapped: false,
} as const
const COINS: DepositTokens = { options: [DAI_COIN], offered: [DAI_COIN], settlement: DAI_COIN }
/** Deposit reads whose coins are a real query entry, and whose limits no test asks for. */
const deposits = (): DepositReads => ({
  coins: queries({ pace: createPace(), visible: memoryStore(true), now: Date.now })<
    [],
    DepositTokens
  >("depositTokens", { load: () => Promise.resolve(COINS) })(),
  limits: () => Promise.reject(new Error("no limits are read here")),
})

export const operations = () =>
  createOperations({ db: openDatabase(memoryBackend()), now: Date.now })
/** A node whose receipts put every transaction in a block. */
const inBlock = { getTxReceipt: () => Promise.resolve({ blockNumber: BLOCK }) } as never

/** An account's name, as its identity holds it. */
export const named = (tag?: string) => memoryStore<string | undefined>(tag).readonly

interface Chain {
  /** What each read of Main's balance gives. */
  read?: () => Promise<bigint>
  /** The page's saved records, an earlier launch's among them. */
  db?: Database
  /** The transfer scan's. */
  catchUp?: CatchUp
}

/** The account's deposit Tasks and what they keep: none run, and every deposit is stored. */
export const sipa = (over: Partial<AccountSipa> = {}): AccountSipa => ({
  tasks: [],
  scan: task("sipaScan", { needs: {}, every: "once", run: async () => {} }),
  replay: memoryStore({ stored: true }).readonly,
  address: {
    state: memoryStore<HeldAddressState>({ handingOut: false, capped: false }).readonly,
    handOut: () => Promise.resolve(),
    drop: () => Promise.resolve(),
  },
  records: memoryStore({ records: [], loaded: true, failed: false }).readonly,
  broadcasts: { wake() {}, hold: () => () => {}, stop() {} },
  ...over,
})

/**
 * An account whose Main figure is the page's, over a balance Store in `db`. Each scan pass stores a
 * read and marks the first balance, as its coordinator does.
 */
export const account = (over: Partial<OpenedAccount> = {}, chain: Chain = {}): OpenedAccount => {
  const milestones = createMilestones({
    catchUp: chain.catchUp ?? createCatchUp(),
    sinceLoad: () => 0,
  })
  const store = createBalanceStore({ db: chain.db ?? openDatabase(memoryBackend()), now: Date.now })
  const read = chain.read ?? (() => Promise.resolve(ATOMIC))
  const { scope, view } = mainFigure(
    store,
    { network: NETWORK, completeAddress: COMPLETE_ADDRESS, mainAddress: TOKEN },
    milestones.sync,
    Date.now,
  )
  const pass = async () => {
    await store.write(scope, TOKEN, await read(), BLOCK)
    milestones.mark("firstBalance")
  }
  return {
    address: ADDRESS,
    role: "sign-up",
    backupEligible: true,
    operations: operations(),
    milestones,
    deposits: deposits(),
    node: inBlock,
    activity: activity(memoryStore(NOTHING_YET).readonly, pass),
    services: {} as OpenedAccount["services"],
    balance: { view, symbol: "DAI", decimals: 18, refresh: pass },
    contacts: {
      list: memoryStore(NOBODY).readonly,
      addContact: () => Promise.resolve("added"),
      renameContact: () => Promise.resolve(null),
      removeContact: () => Promise.resolve(null),
    },
    keys: keyReads("unverified").entry,
    sipa: sipa(),
    findTag: ({ tag }) => Promise.resolve({ tag, payable: true }),
    send: () => Promise.resolve({ ...SENT, included: Promise.resolve() }),
    voucherAvailable: () => Promise.resolve(true),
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
  }
}

/** A key read whose loads answer `answers` in turn: a value, or an error each one throws. */
export function keyReads(
  ...answers: (AccountKeys | "unverified" | Error | Promise<AccountKeys>)[]
) {
  let loads = 0
  const entry = queries({ pace: createPace(), visible: memoryStore(true), now: Date.now })<
    [],
    AccountKeys | "unverified"
  >("accountKeys", {
    load: async () => {
      const answer = answers[loads++]
      if (answer === undefined) throw new Error("no answer left")
      if (answer instanceof Error) throw answer
      return answer
    },
    stale: 0,
  })()
  return { entry, loads: () => loads }
}

export const found = (held = account(), stale = false): FoundAccount => ({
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

export const booted = (over: Partial<BootedWallet> = {}): BootedWallet => ({
  store: "opfs",
  rollupAddress: ROLLUP,
  identity: "l1",
  blockNumber: () => Promise.resolve(BLOCK),
  feesAboveCap: () => Promise.resolve(false),
  find: () => Promise.resolve(found()),
  create: () => Promise.resolve(found()),
  stop: () => Promise.resolve(),
  names: NAMES,
  signupStore: openDatabase(memoryBackend()),
  ...over,
})

/** A wallet whose sign-in opens `held`. */
export const holding = (held: OpenedAccount) => () =>
  Promise.resolve(booted({ find: () => Promise.resolve(found(held)) }))

const facts = {
  build: "2026-11-11T22:00",
  network: "sandbox",
  threads: true,
  prover: "wasm",
} as const
/** The facts as the page posts them, before any sign-up. */
export const posted = {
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
export const BROWSER: Pick<EngineDeps, "ceremony" | "createPasskey"> = {
  ceremony: undefined,
  createPasskey: (ceremony, name) =>
    createPasskey(ceremony, { rpId: "localhost", name, userAgent: "test" }),
}

/** The engine with its states as the app hears them. */
export function running(
  boot: () => Promise<BootedWallet>,
  removeData: () => Promise<void> = () => Promise.resolve(),
  runtimeVisible?: ReadonlyStore<boolean>,
  over: Partial<EngineDeps> = {},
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
    asks: ASKS,
    gate: createProver({ now }),
    boot,
    query: queries({ pace, visible, now }),
    lifecycle,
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
  const hear = (event: AppEvent) => scope.zkmEngine!.lifecycle(event)
  return { engine, states, stop, settled, request, balance, hear, holds, reloads: () => reloads }
}
