/**
 * A page running the verified Tasks, `verifiedAddresses` and `verifiedFill`, over real stores and a
 * real credential Query, with the sends, the witness, the credential's read and the pool's fill
 * faked at their ports.
 */
import type { Address } from "viem"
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
  verifiedFillRunStore,
  verifiedSipaSet,
  type MemoryBackend,
  type Operations,
  type SipaDepositFields,
  type SipaDeposits,
  type SipaOrigin,
  type VerifiedRoutes,
} from "@obsidion/front-core/headless"
import type { AuthorizationWitness, HeldCredential, HeldWitness } from "@obsidion/sdk"
import { sipaPoolDeployment } from "../../../src/flows/deposit/sipaAddresses"
import {
  verifiedAddresses,
  verifiedFill,
  verifiedFillRequests,
  type VerifiedSends,
} from "../../../src/flows/deposit/verifiedAddresses"
import { selectVerifiedReady } from "../../../src/flows/deposit/verifiedReady"
import {
  CREDENTIAL_FLOW,
  issuedSince,
  readCredentialOnIssue,
} from "../../../src/flows/verified/verifyFlow"
import {
  credentialDeadline,
  REAUTHORIZE_SECONDS,
  selectCredential,
  verifiedDeadline,
} from "../../../src/verified/credential"

export const DAY_MS = 86_400_000
export const NOW = Date.UTC(2026, 11, 3, 12)
const ACCOUNT = `0x${"0a".repeat(32)}`
export const SIPA = "0x00000000000000000000000000000000000000c1"
export const NEXT = "0x00000000000000000000000000000000000000c2"
export const LAST = "0x00000000000000000000000000000000000000c3"
const PORTAL = "0x00000000000000000000000000000000000000a9"
export const LIMIT = 1_000n

const TABLE = "0x00000000000000000000000000000000000000f9"
/** The verified factory the deployment replaced. */
export const REPLACED_FACTORY = "0x00000000000000000000000000000000000000f4"

/** The deployment's DAI bridge, which takes verified deposits, and the verified factory's row. */
export const ROUTES: VerifiedRoutes = {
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
  priorSipaGenerations: [
    {
      depositSIPAFactory: REPLACED_FACTORY,
      depositSIPAImplementation: "0x00000000000000000000000000000000000000c4",
      forwardingTable: TABLE,
    },
  ],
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
  /** The address of each send in `sent`. */
  const to: string[] = []
  /** The factory each send in `sent` derives its address on. */
  const factories: string[] = []
  let count = 0
  let hung!: () => void
  const state = {
    held: { kind: "none" } as HeldWitness,
    /** What L1 holds for one authorization, by its Operation, in place of `held`. */
    heldBy: {} as Record<string, HeldWitness>,
    /** Witness reads so far: each is a round of node and L1 calls. */
    reads: 0,
    /** Every witness read waits on this. */
    readable: Promise.resolve() as Promise<void>,
    credential: A_MONTH as HeldCredential | null,
    /** The addresses the pool's next fills derive, one each. */
    fills: [] as string[],
    /** A fill that derives an address waits on this before its run authorizes the address. */
    afterDerive: Promise.resolve() as Promise<void>,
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
    async authorize(record, routes, _deadline, attempt) {
      to.push(record.sipaAddress)
      factories.push(routes.sipaFactory)
      await attempt.onTxHash(hash(), LIMIT)
      await mined("authorize")
    },
    async broadcast(record, routes, { witness, notify }, attempt) {
      to.push(record.sipaAddress)
      factories.push(routes.sipaFactory)
      await attempt.onTxHash(hash())
      await mined(witness.kind, notify)
    },
  }
  /** Fails while `down` names it. */
  const read = <T>(what: "credential" | "fill", value: () => T) => {
    if (state.down === what) throw NODE_DOWN
    return value()
  }
  return { sent, to, factories, sends, state, read }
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
        await world.state.readable
        return world.state.heldBy[authorization] ?? world.state.held
      },
    }),
    renewWithin: REAUTHORIZE_SECONDS,
    l1ChainId: 31337,
  })
  /** The addresses this device sent funds to. */
  const paid = memoryStore<ReadonlySet<string>>(new Set())
  const fillRun = verifiedFillRunStore()
  const { since, request } = verifiedFillRequests({
    issued: issuedSince(operations.view, now()),
    now,
  })
  const fill = verifiedFill({
    ...deps,
    fill: async () => {
      const next = world.read("fill", () => world.state.fills.shift())
      if (!next) return
      await derive(store, next)
      await world.state.afterDerive
    },
    since,
    run: fillRun,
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
  /** What the deposit screen shows for the verified rail, under the credential as last read. */
  const ready = async () =>
    selectVerifiedReady(
      store.view.get(),
      ACCOUNT,
      verifiedSipaSet(ROUTES.bridge.tuple, ROUTES),
      now(),
      {
        since: since.get(),
        run: fillRun.get(),
        standing: selectCredential(await credential.read(), Math.floor(now() / 1000)),
        operations: operations.view.get(),
        paid: paid.get(),
      },
    )
  return {
    store,
    operations,
    run: () => runtime.wake(task),
    /** Settles once the fill's run at the Session's open ends: a wake beside the start joins it. */
    opened: () => runtime.wake(fill),
    runtime,
    ready,
    /** The user asks the deposit screen for an address while none is left. */
    request,
    /** This device begins a send to `address`: the deposit screen holds it before the approval. */
    hold: (address: string) => paid.set(new Set([...paid.get(), address.toLowerCase()])),
  }
}

/** What an address `sipaFactory` derived on the deployment's table commits to. */
const originBy = (sipaFactory: string): SipaOrigin => ({
  protocol: "factory",
  sipaFactory: sipaFactory as Address,
  implementation: ROUTES.depositImplementation as Address,
  intentHash: `0x${"11".repeat(32)}`,
  resweepable: true,
  recoveryAccount: "0x00000000000000000000000000000000000000ee",
  recoveryCommitment: `0x${"22".repeat(32)}`,
  accountFactory: "0x00000000000000000000000000000000000000ac",
  forwardingTable: TABLE,
})

const fields = (
  sipaAddress: string,
  nonce: number,
  sipaFactory = ROUTES.sipaFactory,
): SipaDepositFields => ({
  sipaAddress: sipaAddress as never,
  origin: originBy(sipaFactory),
  recipientL2Address: ACCOUNT,
  messageSecret: `0x0${nonce}`,
  recipientHash: "0x02",
  recoveryAddress: "",
  l1ChainId: 31337,
  networkId: "0xnet",
  amountAtomic: "0",
  tokenSymbol: "DAI",
  phase: "resolved",
  startTime: NOW,
  slot: {
    day: Math.floor(NOW / DAY_MS),
    nonce,
    deployment: sipaPoolDeployment(verifiedSipaSet(ROUTES.bridge.tuple, ROUTES)),
  },
  verified: { authorizations: [] },
})

/** Puts `sipaAddress` in the pool at slot `nonce`, as a fill on `sipaFactory` does. */
export const derive = (
  store: Pick<SipaDeposits, "apply">,
  sipaAddress: string,
  nonce = 1,
  sipaFactory?: string,
) => store.apply(sipaAddress, { type: "derived", fields: fields(sipaAddress, nonce, sipaFactory) })

/** The scan saw a sweep of `sipaAddress` that the portal numbered `inboxIndex`. */
export const swept = (
  store: Pick<SipaDeposits, "apply">,
  sipaAddress: string,
  inboxIndex: string,
) =>
  store.apply(sipaAddress, {
    type: "observed",
    fields: {
      pendingSweeps: [
        {
          inboxIndex,
          amount: "1",
          messageKey: `0x${inboxIndex.padStart(64, "0")}`,
          blockNumber: inboxIndex,
          sweepTxHash: `0x${inboxIndex.padStart(64, "0")}`,
        },
      ],
    },
  })

/**
 * A backend holding a verified address outside the pool that the scan found holding `credit` raw
 * units, with `authorization` made at `at` if given, derived by `sipaFactory`, and paid again after
 * its claimed sweep numbered `claimed`, if given.
 */
export async function funded(
  credit: bigint,
  authorization?: { at: number; maxAmount: bigint },
  sipaFactory?: string,
  claimed?: string,
): Promise<MemoryBackend> {
  const backend = memoryBackend()
  let now = authorization?.at ?? NOW
  const db = openDatabase(backend)
  const store = createSipaDeposits({ db, account: true, now: () => now })
  const { slot: _, ...restored } = fields(SIPA, 1, sipaFactory)
  await store.apply(SIPA, {
    type: "discovered",
    fields: { ...restored, phase: "broadcast", replayed: true },
  })
  if (authorization) {
    const deadline = verifiedDeadline(authorization.at)
    const operationId = "authorize_earlier"
    const maxAmount = authorization.maxAmount.toString()
    await store.apply(SIPA, {
      type: "verifiedAuthorizing",
      authorization: { operationId, deadline, maxAmount },
    })
    await store.apply(SIPA, { type: "verifiedSettled", operationId })
    const operations = createOperations({ db, now: () => now })
    await operations.begin({ operationId, flow: "authorize", summary: "authorize" })
    await operations.apply(operationId, { type: "sent", txHash: `0x${"0e".repeat(32)}` })
    await operations.apply(operationId, { type: "settled", at: now })
  }
  now = NOW
  if (claimed)
    await store.apply(SIPA, {
      type: "claimed",
      sweep: { inboxIndex: claimed, sweepTxHash: `0x${"5e".repeat(32)}`, netAmount: "1" },
    })
  // As the scan writes a payment: one to a claimed address clears what described the claimed one.
  await store.apply(SIPA, {
    type: "observed",
    fields: {
      phase: "sweeping",
      amountAtomic: credit.toString(),
      tokenDecimals: 18,
      fee: "0",
      ...(claimed ? { endTime: undefined, netAmount: undefined, sweepTxHash: undefined } : {}),
    },
  })
  return backend
}

/** A backend holding the pool's verified addresses, SIPA alone by default, as fills leave them. */
export async function pooled(...addresses: string[]): Promise<MemoryBackend> {
  const backend = memoryBackend()
  const store = createSipaDeposits({ db: openDatabase(backend), account: true, now: () => NOW })
  for (const [i, address] of (addresses.length ? addresses : [SIPA]).entries())
    await derive(store, address, i + 1)
  return backend
}

/** A backend holding SIPA in the pool as a fill on the factory since replaced left it. */
export async function pooledOnReplaced(): Promise<MemoryBackend> {
  const backend = memoryBackend()
  const store = createSipaDeposits({ db: openDatabase(backend), account: true, now: () => NOW })
  await derive(store, SIPA, 1, REPLACED_FACTORY)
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

/** Each address's newest authorization, in the order the Store lists them. */
export async function newest(store: Pick<SipaDeposits, "view">) {
  return (await loadRecords(store.view)).map((r) => r.verified?.authorizations.at(-1))
}
