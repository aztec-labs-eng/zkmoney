// The engine over fakes of the wallet it boots and the account it opens, as the app hears it.
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { Grumpkin } from "@aztec-labs/foundation/crypto/grumpkin"
import { createPace } from "@obsidion/core/cadence"
import { Network } from "@obsidion/core/constants"
import {
  balanceScope,
  createBalanceStore,
  createCatchUp,
  createMilestones,
  createOperations,
  createProver,
  fixed,
  fpcRefuels,
  memoryBackend,
  memoryStore,
  openDatabase,
  paylinkView,
  queries,
  transferScanTask,
  type CatchUp,
  type Database,
  type LinkView,
  type ReadonlyStore,
} from "@obsidion/front-core"
import {
  encodeLinkFragment,
  encodePaylinkInline,
  LINK_CLASS_REFUSAL,
  LinkKind,
} from "@obsidion/sdk"
import { expect, vi } from "vitest"
import type { AccountActivity } from "../src/app/activity"
import { mainFigure } from "../src/app/balance"
import {
  createEngine,
  type BootedWallet,
  type EngineDeps,
  type FoundAccount,
  type OpenedAccount,
} from "../src/app/engine"
import { createLifecycle } from "../src/app/lifecycle"
import type { LinkReader } from "../src/app/links"
import { createPasskey } from "../src/app/passkeyCreation"
import { serve, type PageEntry } from "../src/app/serve"
import type {
  AppEvent,
  EngineActivity,
  EngineContacts,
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
const ASSERTION: PasskeyAssertion = {
  credentialId: "id",
  authenticatorData: "00",
  clientDataJSON: "7b7d",
  signature: "30",
}
export const SIGN_IN = JSON.stringify(ASSERTION)

export const SENT = { txHash: "0x01" }
export const PAYLINK = { txHash: "0x02", url: "https://wallet.test/link#a" }
export const REQUEST_LINK = { url: "https://wallet.test/pay/ada#b" }
export const CLAIMED = { txHash: "0x03" }

export const NOTHING_YET: EngineActivity = { items: [], complete: true }
export const NOBODY: EngineContacts = { all: [], recent: [], complete: true }

export const activity = (
  list: ReadonlyStore<EngineActivity>,
  scan: () => unknown = () => {},
  sweep = () => {},
): AccountActivity => ({
  scan: {
    task: transferScanTask({}, async () => (await scan(), true)),
    alsoRead: () => {},
    refreshBalance: async () => void (await scan()),
    dispose: () => {},
  },
  links: () => ({ rescan: () => Promise.resolve(true), reconcile: async () => sweep() }),
  list,
  transactions: memoryStore({ records: [], loaded: true, failed: false }).readonly,
})

export const operations = () =>
  createOperations({ db: openDatabase(memoryBackend()), now: Date.now })
/** A node whose receipts put every transaction in a block. */
const inBlock = { getTxReceipt: () => Promise.resolve({ blockNumber: BLOCK }) } as never

interface Chain {
  /** What each read of Main's balance gives. */
  read?: () => Promise<bigint>
  /** The page's saved records, an earlier launch's among them. */
  db?: Database
  /** The transfer scan's. */
  catchUp?: CatchUp
}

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
    operations: operations(),
    milestones,
    node: inBlock,
    activity: activity(memoryStore(NOTHING_YET).readonly, pass),
    services: {} as OpenedAccount["services"],
    balance: { view, store, symbol: "DAI", decimals: 18 },
    contacts: {
      list: memoryStore(NOBODY).readonly,
      addContact: () => Promise.resolve("added"),
      renameContact: () => Promise.resolve(null),
      removeContact: () => Promise.resolve(null),
    },
    replayDeposits: () => Promise.resolve("stored"),
    refuels: fpcRefuels({
      owed: memoryStore(new Map()),
      refuel: fixed("fpcRefuel", { refuel: () => Promise.resolve() }),
      prover: createProver({ now: Date.now }),
      now: Date.now,
    }),
    findTag: ({ tag }) => Promise.resolve({ tag, payable: true }),
    send: () => Promise.resolve({ ...SENT, included: Promise.resolve() }),
    voucherAvailable: () => Promise.resolve(true),
    createPaylink: () => Promise.resolve({ ...PAYLINK, included: Promise.resolve() }),
    createRequestLink: () => Promise.resolve(REQUEST_LINK),
    claimLink: () => Promise.resolve({ ...CLAIMED, landed: Promise.resolve() }),
    ...over,
  }
}

export const FRAGMENT = encodePaylinkInline({
  secret: new Fr(7n),
  paylinkType: "paylinkDirect",
  classId: new Fr(2n),
  chainId: 31337,
  fallbackKeyHash: new Fr(3n),
  rollupVersion: 1,
  escrowTagSecret: Grumpkin.generator,
})
export const SEED = new Uint8Array(16).fill(9)
export const SHORT = encodeLinkFragment(LinkKind.Paylink, SEED)
/** The escrow note's read of FRAGMENT, as front-core's `viewLink` gives it. */
export const FUNDED: Omit<LinkView, "fragment"> = {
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
export const CHAIN_NOW = 150

/**
 * A reader over front-core's link view, whose short link lands once `misses` lookups found nothing,
 * or is refused as one made with another version.
 */
export function linkReader({ misses = 0, refuse = false } = {}) {
  let asked = 0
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
  }
  return { reader, asked: () => asked, viewed }
}

export const found = (held = account(), stale = false): FoundAccount => ({
  stale,
  open: () => Promise.resolve(held),
})

export const booted = (over: Partial<BootedWallet> = {}): BootedWallet => ({
  store: "opfs",
  rollupAddress: ROLLUP,
  identity: "l1",
  blockNumber: () => Promise.resolve(BLOCK),
  feesAboveCap: () => Promise.resolve(false),
  find: () => Promise.resolve(found()),
  links: linkReader().reader,
  stop: () => Promise.resolve(),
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
/** The facts as the page posts them. */
export const posted = { protocol: 1, ...facts } as const

/** A page with no app to ask for a passkey, as in a plain browser. */
const BROWSER: Pick<EngineDeps, "ceremony" | "createPasskey"> = {
  ceremony: undefined,
  createPasskey: (ceremony, name) =>
    createPasskey(ceremony, { rpId: "localhost", name, userAgent: "test" }),
}

/** The engine with its states as the app hears them. */
export function running(
  boot: () => Promise<BootedWallet>,
  removeData: () => Promise<void> = () => Promise.resolve(),
  runtimeVisible?: ReadonlyStore<boolean>,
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
