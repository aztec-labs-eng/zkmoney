// The engine over fakes of the wallet it boots and the account it opens, as the app hears it.
import { createPace } from "@obsidion/core/cadence"
import {
  createCatchUp,
  createMilestones,
  createOperations,
  createProver,
  memoryBackend,
  memoryStore,
  openDatabase,
  queries,
  type ReadonlyStore,
} from "@obsidion/front-core"
import { expect, vi } from "vitest"
import type { AccountActivity } from "../src/app/activity"
import {
  createEngine,
  type BootedWallet,
  type FoundAccount,
  type OpenedAccount,
} from "../src/app/engine"
import { serve, type PageEntry } from "../src/app/serve"
import type { EngineActivity, EngineContacts, EngineState, PasskeyAssertion } from "../src/protocol"

export const ROLLUP = "0xa85233c63b9ee964add6f2cffe00fd84eb32338f"
export const BLOCK = 42
export const ADDRESS = `0x${"1f".repeat(32)}`
/** More base units than a JSON number holds. */
export const ATOMIC = 2n ** 64n + 1n
export const DAI = { atomic: ATOMIC.toString(), decimals: 18, symbol: "DAI" }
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

export const NOTHING_YET: EngineActivity = { items: [], complete: true }
export const NOBODY: EngineContacts = { all: [], recent: [], complete: true }

export const activity = (
  list: ReadonlyStore<EngineActivity>,
  scan = () => {},
): AccountActivity => ({
  scan: () => Promise.resolve((scan(), true)),
  links: () => Promise.resolve(true),
  list,
  transactions: memoryStore({ records: [], loaded: true, failed: false }).readonly,
})

export const operations = () =>
  createOperations({ db: openDatabase(memoryBackend()), now: Date.now })
/** A node whose receipts put every transaction in a block. */
const inBlock = { getTxReceipt: () => Promise.resolve({ blockNumber: BLOCK }) } as never

export const account = (over: Partial<OpenedAccount> = {}): OpenedAccount => ({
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
  ...over,
})

export const found = (held = account(), stale = false): FoundAccount => ({
  stale,
  open: () => Promise.resolve(held),
})

export const booted = (over: Partial<BootedWallet> = {}): BootedWallet => ({
  store: "opfs",
  rollupAddress: ROLLUP,
  identity: "l1",
  blockNumber: () => Promise.resolve(BLOCK),
  find: () => Promise.resolve(found()),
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

/** The engine with its states as the app hears them. */
export function running(
  boot: () => Promise<BootedWallet>,
  removeData: () => Promise<void> = () => Promise.resolve(),
  runtimeVisible?: ReadonlyStore<boolean>,
) {
  const pace = createPace()
  const visible = memoryStore(true)
  const now = Date.now
  let reloads = 0
  const engine = createEngine({
    ...facts,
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
