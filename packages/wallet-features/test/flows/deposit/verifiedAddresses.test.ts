// @vitest-environment node
/**
 * The verified Tasks walk a pooled verified address to ready on their own: the authorization, then a
 * broadcast per witness. Over real stores and a real credential Query, with the sends, the witness,
 * the credential's read and the pool's fill faked at their ports.
 */
import { afterEach, describe, expect, it, vi } from "vitest"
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
  type Runtime,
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
import { CREDENTIAL_FLOW, issuedSince } from "../../../src/flows/verified/verifyFlow"
import { credentialDeadline, verifiedDeadline } from "../../../src/verified/credential"

const DAY_MS = 86_400_000
const NOW = Date.UTC(2026, 11, 3, 12)
const ACCOUNT = `0x${"0a".repeat(32)}`
const SIPA = "0x00000000000000000000000000000000000000c1"
const NEXT = "0x00000000000000000000000000000000000000c2"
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

/** A node or L1 read that fails. */
const NODE_DOWN = new Error("node down")

/**
 * The chain the sends and witness reads stand for: each send hands its hash on, as the sdk does
 * before the node takes the tx, and is mined at once, unless it is the step `hangOn` names, which
 * the page never sees mined, or `failOn`, which the chain turns down once.
 */
function chain() {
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

let runtimes: Runtime[] = []
afterEach(() => {
  for (const runtime of runtimes) runtime.stop()
  runtimes = []
  vi.useRealTimers()
})

/** A page over `backend` running the Tasks against `world`. */
function openPage(backend: MemoryBackend, world: ReturnType<typeof chain>) {
  const now = () => world.state.now
  const pace = createPace()
  const visible = memoryStore(true).readonly
  const db = openDatabase(backend)
  const store = createSipaDeposits({ db, account: true, now })
  const operations = createOperations({ db, now })
  const credential = queries({ pace, visible, now })<[], HeldCredential | null>("credential", {
    load: async () => world.read("credential", () => world.state.credential),
  })()
  const deps = {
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
  runtimes.push(runtime)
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
const derive = (store: Pick<SipaDeposits, "apply">, sipaAddress: string) =>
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
async function pooled(...addresses: string[]): Promise<MemoryBackend> {
  const backend = memoryBackend()
  const store = createSipaDeposits({ db: openDatabase(backend), account: true, now: () => NOW })
  for (const address of addresses.length ? addresses : [SIPA]) await derive(store, address)
  return backend
}

/** An `issue` settles a minute on: the account holds a new credential. */
async function issue(operations: Operations, world: ReturnType<typeof chain>) {
  world.state.now += 60_000
  const operationId = `${CREDENTIAL_FLOW}_${crypto.randomUUID()}`
  await operations.begin({ operationId, flow: CREDENTIAL_FLOW, summary: "your ID" })
  await operations.apply(operationId, { type: "sent", txHash: `0x${"ee".repeat(32)}` })
  await operations.apply(operationId, { type: "settled", at: world.state.now })
}

/** Each pooled address's newest authorization, in the order the Store lists them. */
async function newest(store: Pick<SipaDeposits, "view">) {
  return (await loadRecords(store.view)).map((r) => r.verified?.authorizations.at(-1))
}

describe("verifiedAddresses", () => {
  it("makes a pooled address ready with no user action as soon as an issue settles", async () => {
    const world = chain()
    world.state.credential = null
    const page = openPage(await pooled(), world)
    await page.opened()
    await page.run()
    expect(world.sent).toEqual([])

    // The credential Query still holds the read from before: the issue alone runs the fill, which
    // reads the credential the issue wrote.
    world.state.credential = A_MONTH
    world.state.held = LOG
    await page.run()
    expect(world.sent).toEqual([])
    await issue(page.operations, world)
    await vi.waitFor(() => expect(world.sent).toEqual([{ step: "authorize" }]))

    await vi.waitFor(async () => {
      await page.run()
      expect(world.sent).toEqual([{ step: "authorize" }, { step: "log", notify: true }])
    })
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
    await page.opened()
    await page.run()
    expect(world.sent).toEqual([{ step: "authorize" }, { step: "log", notify: true }])

    // A hand-out empties the pool, and nothing derives or authorizes until the next open.
    expect(await page.store.handOut([SIPA], NOW)).toMatchObject({ sipaAddress: SIPA })
    world.state.fills = [NEXT]
    await page.run()
    expect(world.sent).toHaveLength(2)
    expect((await loadRecords(page.store.view)).map((r) => r.sipaAddress)).toEqual([SIPA])

    const reopened = openPage(backend, world)
    await reopened.opened()
    await reopened.run()
    expect(world.sent.slice(2)).toEqual([{ step: "authorize" }, { step: "log", notify: true }])
  })

  it.each(["credential", "fill"] as const)(
    "fills and authorizes on the retry of an open whose %s read failed",
    async (down) => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
      const backend = memoryBackend()
      const world = chain()
      world.state.fills = [SIPA]
      world.state.down = down
      const page = openPage(backend, world)
      await page.opened()
      expect(await loadRecords(page.store.view)).toEqual([])

      world.state.down = undefined
      await vi.advanceTimersByTimeAsync(30_000)
      await vi.waitFor(() => expect(world.sent).toEqual([{ step: "authorize" }]))
      expect((await loadRecords(page.store.view)).map((r) => r.sipaAddress)).toEqual([SIPA])
    },
  )

  it.each([
    ["expired", ["authorize", "outbox", "authorize", "outbox"]],
    ["failed", ["authorize", "authorize", "outbox"]],
  ])(
    "authorizes again on its cadence an address whose only authorization %s",
    async (how, steps) => {
      const world = chain()
      world.state.held = OUTBOX
      if (how === "failed") world.state.failOn = "authorize"
      const page = openPage(await pooled(), world)
      await page.opened()
      if (how === "expired") {
        await page.run()
        world.state.now = verifiedDeadline(NOW) * 1000
      }

      await page.run()

      expect(world.sent.map((s) => s.step)).toEqual(steps)
      expect(await newest(page.store)).toMatchObject([
        { deadline: verifiedDeadline(world.state.now), authorized: true },
      ])
    },
  )

  it("reads a witness for a first broadcast ahead of two that wait for the Outbox", async () => {
    const world = chain()
    const page = openPage(await pooled(SIPA, NEXT, LAST), world)
    await page.opened()
    await page.run()
    world.state.held = LOG
    for (let run = 0; run < 3; run++) await page.run()

    expect((await newest(page.store)).map((a) => a?.log?.landed)).toEqual([true, true, true])
  })

  it("reads each waiting address in turn, so one whose Outbox witness never comes holds none back", async () => {
    const world = chain()
    world.state.held = LOG
    const page = openPage(await pooled(SIPA, NEXT, LAST), world)
    await page.opened()
    for (let run = 0; run < 3; run++) await page.run()
    const [, , last] = await newest(page.store)
    world.state.heldBy[last!.operationId] = OUTBOX

    for (let run = 0; run < 3; run++) {
      world.state.now += 30_000
      await page.run()
    }

    expect((await newest(page.store)).map((a) => !!a?.outbox?.landed)).toEqual([false, false, true])
  })

  it.each(["authorize", "log", "outbox"])(
    "resumes after a reload that cut the %s step off, and sends no step twice",
    async (cut) => {
      const backend = await pooled()
      const world = chain()
      world.state.hangOn = cut
      world.state.held = LOG
      const first = openPage(backend, world)
      if (cut !== "authorize") await first.opened()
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
      await second.opened()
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

    await page.opened()
    await page.run()

    expect(world.sent).toEqual([])
    expect(await page.ready()).toEqual({ kind: "none" })
  })

  it("broadcasts under a live authorization while the credential cannot be read, then retries", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const backend = await pooled()
    const world = chain()
    world.state.held = LOG
    const first = openPage(backend, world)
    await first.opened()
    await first.run()
    // A second address whose authorization the chain turns down.
    await derive(first.store, NEXT)
    world.state.failOn = "authorize"
    await issue(first.operations, world)
    await vi.waitFor(() => expect(world.sent).toHaveLength(3))
    first.runtime.stop()

    // The fill waits out the backoff its turned-down send left, so the steps read the credential.
    world.state.down = "credential"
    world.state.held = OUTBOX
    const second = openPage(backend, world)
    await second.run()
    expect(world.sent.map((s) => s.step)).toEqual(["authorize", "log", "authorize", "outbox"])

    world.state.down = undefined
    await vi.advanceTimersByTimeAsync(30_000)
    await vi.waitFor(() =>
      expect(world.sent.map((s) => s.step).slice(4)).toEqual(["authorize", "outbox"]),
    )
  })
})
