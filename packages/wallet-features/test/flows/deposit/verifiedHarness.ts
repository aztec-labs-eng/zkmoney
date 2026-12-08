/**
 * A page running the verified Tasks, `verifiedAddresses` and `verifiedFill`, over real stores and a
 * real credential Query, with the sends, the witness, the credential's read and the pool's fill
 * faked at their ports.
 */
import { afterEach, vi } from "vitest"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { createPace } from "@obsidion/core/cadence"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  createOperations,
  createProver,
  createSipaDeposits,
  fixed,
  loadRecords,
  memoryBackend,
  memoryStore,
  openDatabase,
  queries,
  startRuntime,
  verifiedSipaSet,
  type MemoryBackend,
  type Operations,
  type SipaDeposits,
  type VerifiedRoutes,
} from "@obsidion/front-core/headless"
import type { AuthorizationWitness, HeldCredential, HeldWitness } from "@obsidion/sdk"
import { sipaPoolDeployment } from "../../../src/flows/deposit/sipaAddresses"
import {
  verifiedAddresses,
  verifiedFill,
  type VerifiedSends,
} from "../../../src/flows/deposit/verifiedAddresses"
import { selectVerifiedReady } from "../../../src/flows/verified/verifiedReady"
import {
  CREDENTIAL_FLOW,
  issuedSince,
  readCredentialOnIssue,
} from "../../../src/flows/verified/verifyFlow"
import { credentialDeadline } from "../../../src/verified/credential"

const DAY_MS = 86_400_000
export const NOW = Date.UTC(2026, 11, 3, 12)
const ACCOUNT = `0x${"0a".repeat(32)}`
export const SIPA = "0x00000000000000000000000000000000000000c1"
export const NEXT = "0x00000000000000000000000000000000000000c2"
export const LAST = "0x00000000000000000000000000000000000000c3"
const PORTAL = "0x00000000000000000000000000000000000000a9"
const LIMIT = 1_000n

const TABLE = "0x00000000000000000000000000000000000000f9"

/** The deployment's DAI bridge, which takes verified deposits, and the verified factory's row. */
const ROUTES: VerifiedRoutes = {
  bridge: {
    portal: PORTAL,
    l2Token: `0x${"0d".repeat(32)}`,
    underlying: "0x00000000000000000000000000000000000000d1",
    token: "0x00000000000000000000000000000000000000d1",
    tuple: { rollupVersion: "7", portal: PORTAL, forwardingTable: TABLE } as OxideEnvTuple,
    verification: {
      credentials: `0x${"cc".repeat(32)}`,
      depositAuth: `0x${"1d".repeat(32)}`,
      policyId: 1,
      tier: 1,
      depositLimit: LIMIT.toString(),
    },
  },
  sipaFactory: "0x00000000000000000000000000000000000000f5",
  depositImplementation: "0x00000000000000000000000000000000000000c5",
  forwardingTable: TABLE,
}

export const LOG: HeldWitness = { kind: "log", witness: {} as AuthorizationWitness }
export const OUTBOX: HeldWitness = { kind: "outbox", witness: {} as AuthorizationWitness }
export const A_MONTH: HeldCredential = { validUntil: NOW / 1000 + 30 * 86_400 }

/** A node that says every sent tx was included. */
export const included = {
  getTxReceipt: async () => ({ status: "proposed", executionResult: "success", blockNumber: 9 }),
} as never

/** A node that says every sent tx was dropped, as it does once a reorg removes the tx. */
export const dropped = {
  getTxReceipt: async () => ({ status: "dropped" }),
} as never

/** A node or L1 read that fails. */
const NODE_DOWN = new Error("node down")

/**
 * The chain the sends and witness reads stand for: each send hands its hash on, as the sdk does
 * before the node takes the tx, and is mined at once, unless it is the step `hangOn` names, which
 * the page never sees mined, or `failOn`, which the chain turns down once.
 */
export function chain() {
  const sent: { step: string; notify?: boolean }[] = []
  let count = 0
  let hung!: () => void
  const state = {
    held: { kind: "none" } as HeldWitness,
    /** What L1 holds for one authorization, by its Operation, in place of `held`. */
    heldBy: {} as Record<string, HeldWitness>,
    /** Witness reads so far: each is a round of node and L1 calls. */
    reads: 0,
    credential: A_MONTH as HeldCredential | null,
    /** The addresses the pool's next fills derive, one each. */
    fills: [] as string[],
    /** How long each send waits for its proving slot, ms: the clock moves on by it. */
    slotWait: 0,
    /** Every read of this fails until it is cleared. */
    down: undefined as "credential" | "fill" | undefined,
    hangOn: undefined as string | undefined,
    failOn: undefined as string | undefined,
    now: NOW,
    hung: new Promise<void>((resolve) => (hung = resolve)),
  }
  const mined = async (step: string, notify?: boolean) => {
    sent.push(notify === undefined ? { step } : { step, notify })
    if (step === state.failOn) {
      state.failOn = undefined
      throw new Error(`${step} reverted`)
    }
    if (step !== state.hangOn) return
    hung()
    await new Promise<never>(() => {})
  }
  const hash = () => `0x${(++count).toString(16).padStart(64, "0")}`
  const sends: VerifiedSends = {
    async authorize(_record, _routes, _deadline, attempt) {
      await attempt.onTxHash(hash(), LIMIT)
      await mined("authorize")
    },
    async broadcast(_record, _routes, { witness, notify }, attempt) {
      await attempt.onTxHash(hash())
      await mined(witness.kind, notify)
    },
  }
  /** Fails while `down` names it. */
  const read = <T>(what: "credential" | "fill", value: () => T) => {
    if (state.down === what) throw NODE_DOWN
    return value()
  }
  return { sent, sends, state, read }
}

/** What stops each page the test opened. */
const stops: (() => void)[] = []

/** Stops each test's pages, and the fake timers it set. */
export function stopPages() {
  afterEach(() => {
    for (const stop of stops.splice(0)) stop()
    vi.useRealTimers()
  })
}

/** A page over `backend` running the Tasks against `world`. */
export function openPage(backend: MemoryBackend, world: ReturnType<typeof chain>) {
  const now = () => world.state.now
  const pace = createPace()
  const visible = memoryStore(true).readonly
  const db = openDatabase(backend)
  const store = createSipaDeposits({ db, account: true, now })
  const operations = createOperations({ db, now })
  const credential = queries({ pace, visible, now })<[], HeldCredential | null>("credential", {
    load: async () => world.read("credential", () => world.state.credential),
  })()
  const readOnIssue = readCredentialOnIssue(credential, operations.view)
  const prover = createProver({ now })
  const deps = {
    session: {
      operations,
      page: {
        prover: {
          ...prover,
          runBackground: <T>(start: () => Promise<T>) => {
            world.state.now += world.state.slotWait
            return prover.runBackground(start)
          },
        },
        now,
        platform: { passkey: { isCancelled: () => false } },
      },
    } as never,
    db,
    store,
    wallet: fixed("wallet", {} as never),
    keys: fixed("keys", { recipient: AztecAddress.fromStringUnsafe(ACCOUNT) } as never),
    authorizedUntil: credentialDeadline(credential),
    routes: async () => ROUTES,
    sends: () => world.sends,
  }
  const task = verifiedAddresses({
    ...deps,
    witness: (authorization) => ({
      read: async () => {
        world.state.reads++
        return world.state.heldBy[authorization] ?? world.state.held
      },
    }),
    l1ChainId: 31337,
  })
  const fill = verifiedFill({
    ...deps,
    fill: async () => {
      const next = world.read("fill", () => world.state.fills.shift())
      if (next) await derive(store, next)
    },
    since: issuedSince(operations.view, now()),
  })
  const runtime = startRuntime([task, fill], {
    db,
    milestones: { after: async () => true, reached: () => true },
    visible,
    pace,
    now,
    sinceLoad: () => performance.now(),
  })
  stops.push(() => runtime.stop(), readOnIssue)
  const ready = async () => selectVerifiedReady(store.view.get(), ACCOUNT, now())
  return {
    store,
    operations,
    run: () => runtime.wake(task),
    /** Settles once the fill's run at the Session's open ends: a wake beside the start joins it. */
    opened: () => runtime.wake(fill),
    runtime,
    ready,
  }
}

/** Puts `sipaAddress` in the pool, as a fill does. */
export const derive = (store: Pick<SipaDeposits, "apply">, sipaAddress: string) =>
  store.apply(sipaAddress, {
    type: "derived",
    fields: {
      sipaAddress: sipaAddress as never,
      recipientL2Address: ACCOUNT,
      messageSecret: "0x01",
      recipientHash: "0x02",
      recoveryAddress: "",
      l1ChainId: 31337,
      networkId: "0xnet",
      amount: "0",
      tokenSymbol: "DAI",
      phase: "resolved",
      startTime: NOW,
      slot: {
        day: Math.floor(NOW / DAY_MS),
        nonce: 1,
        deployment: sipaPoolDeployment(verifiedSipaSet(ROUTES.bridge.tuple, ROUTES)),
      },
      verified: { authorizations: [] },
    },
  })

/** A backend holding the pool's verified addresses, SIPA alone by default, as fills leave them. */
export async function pooled(...addresses: string[]): Promise<MemoryBackend> {
  const backend = memoryBackend()
  const store = createSipaDeposits({ db: openDatabase(backend), account: true, now: () => NOW })
  for (const address of addresses.length ? addresses : [SIPA]) await derive(store, address)
  return backend
}

/** An `issue` settles a minute on: the account holds a new credential. */
export async function issue(operations: Operations, world: ReturnType<typeof chain>) {
  world.state.now += 60_000
  const operationId = `${CREDENTIAL_FLOW}_${crypto.randomUUID()}`
  await operations.begin({ operationId, flow: CREDENTIAL_FLOW, summary: "your ID" })
  await operations.apply(operationId, { type: "sent", txHash: `0x${"ee".repeat(32)}` })
  await operations.apply(operationId, { type: "settled", at: world.state.now })
}

/** Each pooled address's newest authorization, in the order the Store lists them. */
export async function newest(store: Pick<SipaDeposits, "view">) {
  return (await loadRecords(store.view)).map((r) => r.verified?.authorizations.at(-1))
}
