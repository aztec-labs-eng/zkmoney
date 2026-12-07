// @vitest-environment node
/**
 * The verified Task walks a verified address to ready on its own: the authorization, then a
 * broadcast per witness, again ahead of the deadline or for a balance no authorization admits. Over
 * real stores, with the sends, the witness, the credential and the pool's fill faked at their ports.
 */
import { formatUnits, type Address } from "viem"
import { afterEach, describe, expect, it } from "vitest"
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
  startRuntime,
  verifiedSipaSet,
  type MemoryBackend,
  type Operations,
  type Runtime,
  type VerifiedRoutes,
  type SipaDepositFields,
  type SipaDeposits,
  type SipaOrigin,
} from "@obsidion/front-core/headless"
import type { AuthorizationWitness, HeldCredential, HeldWitness } from "@obsidion/sdk"
import { sipaPoolDeployment } from "../../../src/flows/deposit/sipaAddresses"
import { verifiedAddresses, type VerifiedSends } from "../../../src/flows/deposit/verifiedAddresses"
import { selectVerifiedReady } from "../../../src/flows/deposit/verifiedReady"
import { CREDENTIAL_FLOW } from "../../../src/flows/verified/verifyFlow"
import {
  coveredDeadline,
  REAUTHORIZE_SECONDS,
  verifiedDeadline,
} from "../../../src/verified/credential"

const DAY_MS = 86_400_000
const NOW = Date.UTC(2026, 11, 3, 12)
const ACCOUNT = `0x${"0a".repeat(32)}`
const SIPA = "0x00000000000000000000000000000000000000c1"
const NEWER = "0x00000000000000000000000000000000000000c2"
const LAST = "0x00000000000000000000000000000000000000c3"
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

const LOG: HeldWitness = { kind: "log", witness: {} as AuthorizationWitness }
const OUTBOX: HeldWitness = { kind: "outbox", witness: {} as AuthorizationWitness }
const A_MONTH: HeldCredential = { validUntil: NOW / 1000 + 30 * 86_400 }

/** A node that says every sent tx was included. */
const included = {
  getTxReceipt: async () => ({ status: "proposed", executionResult: "success", blockNumber: 9 }),
} as never

/**
 * The chain the sends and witness reads stand for: each send hands its hash on, as the sdk does
 * before the node takes the tx, and is mined at once, unless it is the step `hangOn` names, which
 * the page never sees mined.
 */
function chain() {
  const sent: { step: string; notify?: boolean }[] = []
  /** The address of each send in `sent`. */
  const to: string[] = []
  let count = 0
  let hung!: () => void
  const state = {
    held: { kind: "none" } as HeldWitness,
    /** Witness reads so far: each is a round of node and L1 calls. */
    reads: 0,
    credential: A_MONTH as HeldCredential | null,
    /** The addresses the pool's next fills derive, one each. */
    fills: [] as string[],
    hangOn: undefined as string | undefined,
    now: NOW,
    hung: new Promise<void>((resolve) => (hung = resolve)),
  }
  const mined = async (step: string, notify?: boolean) => {
    sent.push(notify === undefined ? { step } : { step, notify })
    if (step !== state.hangOn) return
    hung()
    await new Promise<never>(() => {})
  }
  const hash = () => `0x${(++count).toString(16).padStart(64, "0")}`
  const sends: VerifiedSends = {
    async authorize(record, _routes, _deadline, attempt) {
      to.push(record.sipaAddress)
      await attempt.onTxHash(hash(), LIMIT)
      await mined("authorize")
    },
    async broadcast(record, _routes, { witness, notify }, attempt) {
      to.push(record.sipaAddress)
      await attempt.onTxHash(hash())
      await mined(witness.kind, notify)
    },
  }
  return { sent, to, sends, state }
}

let runtimes: Runtime[] = []
afterEach(() => {
  for (const runtime of runtimes) runtime.stop()
  runtimes = []
})

/** A page over `backend` running the Task against `world`. */
function openPage(backend: MemoryBackend, world: ReturnType<typeof chain>) {
  const now = () => world.state.now
  const db = openDatabase(backend)
  const store = createSipaDeposits({ db, account: true, now })
  const operations = createOperations({ db, now })
  const task = verifiedAddresses({
    session: {
      operations,
      page: {
        prover: createProver({ now }),
        now,
        platform: { passkey: { isCancelled: () => false } },
      },
    } as never,
    db,
    store,
    wallet: fixed("wallet", {} as never),
    keys: fixed("keys", { recipient: AztecAddress.fromStringUnsafe(ACCOUNT) } as never),
    authorizedUntil: async (now) => coveredDeadline(world.state.credential, now),
    renewWithin: REAUTHORIZE_SECONDS,
    fill: async () => {
      const next = world.state.fills.shift()
      if (next) await fill(store, next, 1)
    },
    issueFlow: CREDENTIAL_FLOW,
    routes: async () => ROUTES,
    witness: () => ({
      read: async () => {
        world.state.reads++
        return world.state.held
      },
    }),
    sends: () => world.sends,
    l1ChainId: 31337,
  })
  const runtime = startRuntime([task], {
    db,
    milestones: { after: async () => true, reached: () => true },
    visible: memoryStore(true).readonly,
    pace: createPace(),
    now,
    sinceLoad: () => performance.now(),
  })
  runtimes.push(runtime)
  const ready = async () =>
    selectVerifiedReady(
      store.view.get(),
      ACCOUNT,
      verifiedSipaSet(ROUTES.bridge.tuple, ROUTES),
      now(),
    )
  return { store, operations, run: () => runtime.wake(task), runtime, ready }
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
  amount: "0",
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

/** Fills the pool with `sipaAddress`, as a fill does. */
const fill = (store: Pick<SipaDeposits, "apply">, sipaAddress: string, nonce: number) =>
  store.apply(sipaAddress, { type: "derived", fields: fields(sipaAddress, nonce) })

/** The scan saw a sweep of `sipaAddress` that the portal numbered `inboxIndex`. */
const swept = (store: Pick<SipaDeposits, "apply">, sipaAddress: string, inboxIndex: string) =>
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
 * units, with `authorization` made at `at` if given, derived by `sipaFactory`.
 */
async function funded(
  credit: bigint,
  authorization?: { at: number; maxAmount: bigint },
  sipaFactory?: string,
): Promise<MemoryBackend> {
  const backend = memoryBackend()
  let now = authorization?.at ?? NOW
  const store = createSipaDeposits({ db: openDatabase(backend), account: true, now: () => now })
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
  }
  now = NOW
  await store.apply(SIPA, {
    type: "observed",
    fields: { phase: "sweeping", amount: formatUnits(credit, 18), tokenDecimals: 18, fee: "0" },
  })
  return backend
}

/** A backend holding the pool's verified addresses, SIPA alone by default, as fills leave them. */
async function pooled(...addresses: string[]): Promise<MemoryBackend> {
  const backend = memoryBackend()
  const store = createSipaDeposits({ db: openDatabase(backend), account: true, now: () => NOW })
  for (const [i, address] of (addresses.length ? addresses : [SIPA]).entries())
    await fill(store, address, i + 1)
  return backend
}

/** An `issue` settles: the account holds a new credential. */
async function issue(operations: Operations) {
  const operationId = `${CREDENTIAL_FLOW}_${crypto.randomUUID()}`
  await operations.begin({ operationId, flow: CREDENTIAL_FLOW, summary: "your ID" })
  await operations.apply(operationId, { type: "sent", txHash: `0x${"ee".repeat(32)}` })
  await operations.apply(operationId, { type: "settled", at: NOW })
}

describe("verifiedAddresses", () => {
  it("makes a pooled address ready with no user action once an issue settles", async () => {
    const world = chain()
    world.state.credential = null
    const page = openPage(await pooled(), world)
    await page.run()
    expect(world.sent).toEqual([])

    world.state.credential = A_MONTH
    world.state.held = LOG
    // Only the Session's first run and the first after an issue authorize a fresh address.
    await page.run()
    expect(world.sent).toEqual([])
    await issue(page.operations)
    await page.run()

    expect(world.sent).toEqual([{ step: "authorize" }, { step: "log", notify: true }])
    expect(await page.ready()).toEqual({
      kind: "ready",
      address: SIPA,
      deadline: verifiedDeadline(NOW),
    })

    world.state.held = OUTBOX
    await page.run()
    await page.run()
    expect(world.sent.slice(2)).toEqual([{ step: "outbox", notify: false }])
  })

  it("fills the pool and authorizes the address it derives only when the Session opens", async () => {
    const backend = memoryBackend()
    const world = chain()
    world.state.held = LOG
    world.state.fills = [SIPA]
    const page = openPage(backend, world)
    await page.run()
    expect(world.sent).toEqual([{ step: "authorize" }, { step: "log", notify: true }])

    // A hand-out empties the pool, and nothing derives or authorizes until the next open.
    expect(await page.store.handOut([SIPA], NOW)).toMatchObject({ sipaAddress: SIPA })
    world.state.fills = [NEWER]
    await page.run()
    expect(world.sent).toHaveLength(2)

    await openPage(backend, world).run()
    expect(world.sent.slice(2)).toEqual([{ step: "authorize" }, { step: "log", notify: true }])
  })

  it("reads a witness for a first broadcast ahead of two that wait for the Outbox", async () => {
    const world = chain()
    const page = openPage(await pooled(SIPA, NEWER, LAST), world)
    await page.run()
    world.state.held = LOG
    for (let run = 0; run < 3; run++) await page.run()

    const records = await loadRecords(page.store.view)
    expect(records.map((r) => r.verified?.authorizations.at(-1)?.log?.landed)).toEqual([
      true,
      true,
      true,
    ])

    // A sweep puts the last one back ahead of the two still waiting.
    await swept(page.store, LAST, "7")
    await page.run()
    expect(world.to.slice(6)).toEqual([LAST])
  })

  it.each(["authorize", "log", "outbox"])(
    "resumes after a reload that cut the %s step off, and sends no step twice",
    async (cut) => {
      const backend = await pooled()
      const world = chain()
      world.state.hangOn = cut
      world.state.held = LOG
      const first = openPage(backend, world)
      if (cut === "outbox") {
        await first.run()
        world.state.held = OUTBOX
      }
      void first.run()
      await world.state.hung
      first.runtime.stop()

      const second = openPage(backend, world)
      world.state.hangOn = undefined
      const reads = world.state.reads
      await second.run()
      // Its tx is still pending: the record waits for the chain, and reads no witness meanwhile.
      const steps = ["authorize", "log", "outbox"]
      expect(world.sent.map((s) => s.step)).toEqual(steps.slice(0, steps.indexOf(cut) + 1))
      expect(world.state.reads).toBe(reads)

      await second.operations.resolveSent(included)
      await second.run()
      world.state.held = OUTBOX
      await second.run()

      expect(world.sent.map((s) => s.step)).toEqual(steps)
      const [record] = await loadRecords(second.store.view)
      expect(record?.verified?.authorizations).toMatchObject([
        { authorized: true, log: { landed: true }, outbox: { landed: true } },
      ])
    },
  )

  it.each<[string, HeldCredential | null]>([
    ["no credential", null],
    ["a credential that ends before the deadline", { validUntil: verifiedDeadline(NOW) - 1 }],
  ])("sends nothing with %s", async (_, credential) => {
    const world = chain()
    world.state.credential = credential
    world.state.held = LOG
    const page = openPage(await pooled(), world)

    await page.run()

    expect(world.sent).toEqual([])
    expect(await page.ready()).toEqual({ kind: "none" })
  })

  it("authorizes a pooled address again under 2 days from its deadline, sending nothing twice across a reload", async () => {
    const backend = await pooled()
    const world = chain()
    world.state.held = OUTBOX
    const first = openPage(backend, world)
    await first.run()
    expect(world.sent).toEqual([{ step: "authorize" }, { step: "outbox", notify: true }])

    world.state.now = verifiedDeadline(NOW) * 1000 - DAY_MS
    world.state.hangOn = "authorize"
    void first.run()
    await world.state.hung
    first.runtime.stop()
    world.state.hangOn = undefined
    const second = openPage(backend, world)
    await second.run()
    expect(world.sent.map((s) => s.step)).toEqual(["authorize", "outbox", "authorize"])

    await second.operations.resolveSent(included)
    await second.run()
    await second.run()

    expect(world.sent.map((s) => s.step)).toEqual(["authorize", "outbox", "authorize", "outbox"])
    const [record] = await loadRecords(second.store.view)
    expect(record?.verified?.authorizations).toMatchObject([
      { deadline: verifiedDeadline(NOW), outbox: { landed: true } },
      { deadline: verifiedDeadline(world.state.now), authorized: true, outbox: { landed: true } },
    ])
  })

  it("keeps only the newest address handed out ahead of its deadline, leaving an older one with no balance to lapse", async () => {
    const backend = await pooled()
    const world = chain()
    world.state.held = OUTBOX
    const page = openPage(backend, world)
    await page.run()
    await page.store.apply(SIPA, { type: "shown", at: NOW })
    await fill(page.store, NEWER, 2)
    await issue(page.operations)
    await page.run()
    await page.store.apply(NEWER, { type: "shown", at: NOW + 1 })
    expect(world.to).toEqual([SIPA, SIPA, NEWER, NEWER])

    world.state.now = verifiedDeadline(NOW) * 1000 - DAY_MS
    await page.run()

    expect(world.sent.slice(4).map((s) => s.step)).toEqual(["authorize", "outbox"])
    expect(world.to.slice(4)).toEqual([NEWER, NEWER])
  })

  it.each<[string, Parameters<typeof funded>[1]]>([
    ["restored from the chain", undefined],
    ["whose authorization expired", { at: NOW - 10 * DAY_MS, maxAmount: LIMIT }],
    ["above its authorization's amount", { at: NOW - DAY_MS, maxAmount: 100n }],
  ])(
    "authorizes and broadcasts an address outside the pool %s once it holds a balance",
    async (_, authorization) => {
      const world = chain()
      world.state.held = LOG
      const page = openPage(await funded(500n, authorization), world)

      await page.run()

      expect(world.sent.map((s) => s.step)).toEqual(["authorize", "log"])
      expect(world.to).toEqual([SIPA, SIPA])
      expect(await page.ready()).toEqual({ kind: "none" })
    },
  )

  it("authorizes no funded address that another factory derived on the same table", async () => {
    const world = chain()
    world.state.held = LOG
    const page = openPage(
      await funded(500n, undefined, "0x00000000000000000000000000000000000000f6"),
      world,
    )

    await page.run()

    expect(world.sent).toEqual([])
  })

  it("broadcasts again after each sweep, with the Outbox witness once it holds and the log one before", async () => {
    const world = chain()
    world.state.held = LOG
    const page = openPage(await pooled(), world)
    await page.run()
    await swept(page.store, SIPA, "7")
    await page.run()
    await page.run()
    world.state.held = OUTBOX
    await page.run()
    await swept(page.store, SIPA, "9")
    await page.run()
    await page.run()

    expect(world.sent).toEqual([
      { step: "authorize" },
      { step: "log", notify: true },
      { step: "log", notify: false },
      { step: "outbox", notify: false },
      { step: "outbox", notify: false },
    ])
  })

  it("sends no broadcast again while one is pending, nor twice across a reload", async () => {
    const backend = await pooled()
    const world = chain()
    world.state.held = OUTBOX
    const first = openPage(backend, world)
    await first.run()
    await swept(first.store, SIPA, "7")
    world.state.hangOn = "outbox"
    void first.run()
    await world.state.hung
    first.runtime.stop()
    world.state.hangOn = undefined

    const second = openPage(backend, world)
    await second.run()
    expect(world.sent.map((s) => s.step)).toEqual(["authorize", "outbox", "outbox"])
    await second.operations.resolveSent(included)
    await second.run()
    await second.run()

    expect(world.sent.map((s) => s.step)).toEqual(["authorize", "outbox", "outbox"])
    expect(await second.ready()).toMatchObject({ kind: "ready" })
  })

  it("sends no broadcast again after the deadline", async () => {
    const world = chain()
    world.state.held = OUTBOX
    const page = openPage(await pooled(), world)
    await page.run()
    await swept(page.store, SIPA, "7")
    world.state.credential = null
    world.state.now = verifiedDeadline(NOW) * 1000

    await page.run()

    expect(world.sent.map((s) => s.step)).toEqual(["authorize", "outbox"])
  })

  it("authorizes nothing ahead of a deadline or for a balance while no credential covers the new deadline, yet broadcasts under the live one", async () => {
    const backend = await pooled()
    const world = chain()
    world.state.held = LOG
    await openPage(backend, world).run()
    const later = verifiedDeadline(NOW) * 1000 - DAY_MS
    world.state.credential = { validUntil: verifiedDeadline(later) - 1 }
    world.state.now = later
    world.state.held = OUTBOX
    const restored = openPage(await funded(500n), world)

    await openPage(backend, world).run()
    await restored.run()

    expect(world.sent.map((s) => s.step)).toEqual(["authorize", "log", "outbox"])
  })
})
