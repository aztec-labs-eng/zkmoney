// The wait for a deposit address's announcement, over the shared broadcasts task, while the phone
// cuts the attempt under way.
import type { TxHash } from "@aztec-labs/stdlib/tx"
import { createPace } from "@obsidion/core/cadence"
import {
  broadcastDeferral,
  broadcastJob,
  createClock,
  createOperations,
  createSipaDeposits,
  fixed,
  memoryBackend,
  memoryStore,
  openDatabase,
  sipaBroadcasts,
  startRuntime,
  type BroadcastExecutor,
  type Runtime,
  type Session,
} from "@obsidion/front-core/headless"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { announced } from "../src/app/announcedAddress"
import { createLifecycle } from "../src/app/lifecycle"

const NOW = Date.parse("2026-12-29T11:48:35Z")
const ADDRESS = `0x${"c1".repeat(20)}`
const OTHER = `0x${"c2".repeat(20)}`
const PROOF_MS = 10_000
const LANDING_MS = 10_000

/**
 * Where an attempt stops: at a read before its proof, in the proof, or at the send, which the node
 * never got (`send`) or got and could not confirm (`reply`).
 */
type Stop = "read" | "proof" | "send" | "reply"
/**
 * What becomes of an attempt: `cut` fails once the app is back, as does one the node took and
 * `forgot`, `hung` never ends, `failed` fails at once, and `putOff` waits for the @tag to register.
 */
interface Fate {
  at: Stop
  how: "cut" | "forgot" | "hung" | "failed" | "putOff"
}

const FAILED: Fate = { at: "read", how: "failed" }

/** The chain, and the fate of each attempt to come. One with none goes through. */
function network() {
  const taken = new Map<string, { address: string; at: number }>()
  const forgotten = new Set<string>()
  const times = { proof: PROOF_MS, upload: 0, landing: LANDING_MS, catchUp: 0 }
  const included = (at: number) => Date.now() - at >= times.landing
  const landed = () =>
    [...taken.values()].filter(({ at }) => included(at)).map(({ address }) => address)
  return {
    /**
     * How long a proof, its upload to the node and a landing take. With a `catchUp`, a send ends
     * that long after its landing, as the wallet's does once its private data caught up.
     */
    times,
    fates: [] as (Fate | undefined)[],
    /** When each attempt began. */
    attempts: [] as number[],
    /** The address of each announcement on chain, each of which spent one sponsored use. */
    landed,
    take: (txHash: string, address: string) => taken.set(txHash, { address, at: Date.now() }),
    forget: (txHash: string) => forgotten.add(txHash),
    async state(txHash: string) {
      const tx = forgotten.has(txHash) ? undefined : taken.get(txHash)
      return !tx ? "dropped" : included(tx.at) ? "included" : "pending"
    },
  } as const
}

const runtimes: Runtime[] = []

/** The app on a phone: one page over the phone's saved data, and the chain it announces to. */
function phone(chain = network(), backend = memoryBackend()) {
  const pace = createPace()
  const holds: boolean[] = []
  const lifecycle = createLifecycle(pace, (held) => holds.push(held))
  const { visible } = lifecycle
  const paying = memoryStore(false)
  const db = openDatabase(backend)
  const now = () => Date.now()
  const operations = createOperations({ db, now })
  const store = createSipaDeposits({ db, account: true, now })
  /** What fails once the app is back. */
  const cut: (() => void)[] = []
  /** The phone runs the app in the background only while it holds time for it. */
  let expired = false
  const runs = () => visible.get() || (!expired && holds.at(-1) === true)
  /** Sends the transaction to the node, from its start again when the phone suspended the app. */
  const upload = async () => {
    for (let done = 0; done < chain.times.upload; done += 100) {
      await new Promise((resolve) => setTimeout(resolve, 100))
      if (runs()) continue
      await new Promise<void>((resolve) => cut.push(resolve))
      done = 0
    }
  }
  const executor: BroadcastExecutor = {
    landed: async (job) => chain.landed().includes(job.address),
    async send(job, { onTxHash }) {
      const fate = chain.fates.shift()
      const txHash = `0x${String(chain.attempts.push(now())).padStart(64, "0")}`
      const reach = async (stop: Stop) => {
        if (fate?.at !== stop) return
        if (fate.how === "hung") await new Promise(() => {})
        if (fate.how === "forgot") chain.forget(txHash)
        if (fate.how === "cut" || fate.how === "forgot")
          await new Promise<void>((resolve) => cut.push(resolve))
        throw new Error("The network connection was lost.")
      }
      if (fate?.how === "putOff") return broadcastDeferral(now() + 30_000, "registration")
      await reach("read")
      await new Promise((resolve) => setTimeout(resolve, chain.times.proof))
      await reach("proof")
      await onTxHash(txHash, [])
      await reach("send")
      await upload()
      chain.take(txHash, job.address)
      await reach("reply")
      const { landing, catchUp } = chain.times
      if (catchUp) await new Promise((resolve) => setTimeout(resolve, landing + catchUp))
      return txHash
    },
  }
  const broadcasts = sipaBroadcasts<object>({
    wallet: fixed("wallet", {}),
    db,
    store,
    operations,
    executors: () => ({ slot: executor, registration: executor, rotation: executor }),
    txState: (_wallet, txHash) => chain.state(txHash),
    runExclusive: (attempt) => attempt(),
    busy: () => paying.get(),
    describe: () => ({ flow: "deposit", summary: "Deposit address" }),
    now,
  })
  const runtime = startRuntime([broadcasts.task], {
    db,
    milestones: { after: async () => true, reached: () => true },
    visible,
    pace,
    now,
    sinceLoad: () => Date.now() - NOW,
  })
  runtimes.push(runtime)
  const session = {
    page: { visible, now, seconds: createClock(1_000, now) },
    sipaDeposits: store,
    operations,
    wallet: {
      ready: async () => ({
        node: {
          getTxReceipt: async (txHash: TxHash) => {
            const state = await chain.state(txHash.toString())
            if (state === "included")
              return { status: "proposed", executionResult: "success", blockNumber: 1 }
            return { status: state }
          },
        },
      }),
    },
    railPending: memoryStore({ status: "ready", value: { pending: "message" } }).readonly,
    wakeBroadcasts: () => void runtime.wake(broadcasts.task),
  } as unknown as Session
  return {
    chain,
    holds,
    paying,
    owe: (address = ADDRESS) =>
      store.oweBroadcast(address, { kind: "deposit", source: { type: "slot" } }),
    /** Whether the page's records say `address`'s announcement landed. */
    recorded: (address = ADDRESS) =>
      broadcastJob(store.view.get().records, address)?.state === "landed",
    /** What the wait answered so far. */
    ask(address = ADDRESS) {
      const seen: { shown?: true; code?: string } = {}
      announced(session, address, lifecycle.backgroundWork).then(
        () => (seen.shown = true),
        (error) => (seen.code = error.code),
      )
      return seen
    },
    /** The app is away for `ms`. iOS ends its background time after 30 seconds. */
    async away(ms: number) {
      lifecycle.hear("background")
      await vi.advanceTimersByTimeAsync(Math.min(ms, 30_000))
      if (ms > 30_000) {
        expired = true
        lifecycle.hear("expired")
        await vi.advanceTimersByTimeAsync(ms - 30_000)
      }
      expired = false
      lifecycle.hear("foreground")
      for (const fail of cut.splice(0)) fail()
    },
    /** iOS ended the page's process: the app loads another over the saved data. */
    restart() {
      runtime.stop()
      return phone(chain, backend)
    },
  }
}

/** A phone whose account owes the announcement, with the fate of each of its attempts. */
async function owing(...fates: (Fate | undefined)[]) {
  const app = phone()
  app.chain.fates.push(...fates)
  await app.owe()
  return app
}
const open = (seconds: number) => vi.advanceTimersByTimeAsync(seconds * 1_000)

beforeEach(() => void vi.useFakeTimers({ now: NOW }))
afterEach(() => {
  for (const runtime of runtimes.splice(0)) runtime.stop()
  vi.useRealTimers()
})

/** The background time held for the whole wait, and given back. */
const HELD = [true, false]

describe("the wait for an announcement the app left", () => {
  it.each([
    { cut: "a read", at: "read", how: "cut", attempts: 2 },
    { cut: "the proof", at: "proof", how: "cut", attempts: 2 },
    { cut: "the send", at: "send", how: "cut", attempts: 2 },
    { cut: "the send's reply", at: "reply", how: "cut", attempts: 1 },
    { cut: "a send the node forgot", at: "reply", how: "forgot", attempts: 1 },
  ] as const)(
    "goes on when the phone cut $cut, and announces the address once",
    async ({ at, how, attempts }) => {
      const app = await owing({ at, how })
      const seen = app.ask()
      await open(2)
      await app.away(120_000)
      const back = Date.now()
      await open(1)
      expect(seen).toEqual(attempts === 1 ? { shown: true } : {})
      expect(app.chain.attempts).toHaveLength(attempts)
      if (attempts === 2) expect(app.chain.attempts[1]).toBe(back)
      await open(30)
      expect(seen).toEqual({ shown: true })
      expect(app.chain.landed()).toEqual([ADDRESS])
      expect(app.holds).toEqual(HELD)
    },
  )

  it("uploads the transaction while the app is away, when it is left just after the proof", async () => {
    const app = await owing()
    app.chain.times.upload = 3_000
    const seen = app.ask()
    await open(11)
    await app.away(28_000)
    await open(0)
    expect(seen).toEqual({ shown: true })
    expect(app.chain.landed()).toEqual([ADDRESS])
    expect(app.holds).toEqual(HELD)
  })

  it("sends the transaction again when the background time ran out during its upload", async () => {
    const app = await owing()
    app.chain.times.upload = 40_000
    const seen = app.ask()
    await open(11)
    await app.away(60_000)
    await open(39)
    expect(app.chain.landed()).toEqual([])
    await open(15)
    expect(seen).toEqual({ shown: true })
    expect(app.chain.attempts).toHaveLength(1)
  })

  it("makes one attempt over several short trips, and shows the address by the last return", async () => {
    const app = await owing()
    app.chain.times.upload = 3_000
    const seen = app.ask()
    for (const [here, gone] of [
      [1, 1],
      [2, 4],
      [3, 5],
      [1, 20],
    ] as const) {
      await open(here)
      expect(seen).toEqual({})
      await app.away(gone * 1_000)
    }
    await open(0)
    expect(seen).toEqual({ shown: true })
    expect(app.chain.attempts).toHaveLength(1)
    expect(app.chain.landed()).toEqual([ADDRESS])
    expect(app.holds).toEqual(HELD)
  })

  it("goes on after the attempt failed while the app was away", async () => {
    const app = await owing({ at: "read", how: "failed" }, { at: "read", how: "cut" })
    const seen = app.ask()
    await app.away(55_000)
    await open(1)
    expect(seen).toEqual({})
    expect(app.chain.attempts).toHaveLength(3)
    await open(30)
    expect(seen).toEqual({ shown: true })
  })

  it("lands while the app is away when the task runs a dropped one again", async () => {
    const app = await owing({ at: "send", how: "failed" })
    const seen = app.ask()
    await open(2)
    await app.away(120_000)
    await open(0)
    expect(seen).toEqual({ shown: true })
    expect(app.chain.attempts).toHaveLength(2)
    expect(app.holds).toEqual(HELD)
  })

  it("goes on after the attempt was put off while the app was away", async () => {
    const app = await owing({ at: "read", how: "putOff" })
    const seen = app.ask()
    await app.away(31_000)
    await open(30)
    expect(seen).toEqual({ shown: true })
  })

  it("gives one sent while the app was away its own two minutes to land", async () => {
    const app = await owing()
    Object.assign(app.chain.times, { proof: 100_000, landing: 100_000 })
    const seen = app.ask()
    await open(95)
    await app.away(31_000)
    await open(80)
    expect(seen).toEqual({ shown: true })
    expect(app.chain.attempts).toHaveLength(1)
  })

  it("ends once two attempts failed after the return", async () => {
    const app = await owing({ at: "proof", how: "cut" }, FAILED, FAILED)
    const seen = app.ask()
    await open(2)
    await app.away(120_000)
    await open(4)
    expect(seen).toEqual({})
    await open(2)
    expect(seen).toEqual({ code: "deposit.broadcastFailed" })
  })

  it("counts failures anew after each return", async () => {
    const app = await owing(FAILED, { at: "proof", how: "cut" }, FAILED)
    const seen = app.ask()
    await open(7)
    await app.away(120_000)
    await open(40)
    expect(seen).toEqual({ shown: true })
    expect(app.chain.attempts).toHaveLength(4)
  })

  it.each([
    { cut: "in the proof", at: "proof", attempts: 2 },
    { cut: "once the node had the transaction", at: "reply", attempts: 1 },
  ] as const)(
    "starts over in the page that replaces one ended $cut, and announces the address once",
    async ({ at, attempts }) => {
      const app = await owing({ at, how: "hung" })
      app.ask()
      await open(11)
      const next = app.restart()
      const seen = next.ask()
      await open(30)
      expect(seen).toEqual({ shown: true })
      expect(app.chain.attempts).toHaveLength(attempts)
      expect(app.chain.landed()).toEqual([ADDRESS])
    },
  )
})

describe("the wait for an announcement with the app open", () => {
  it("tries once more, five seconds after an attempt failed", async () => {
    const app = await owing({ at: "proof", how: "failed" })
    const seen = app.ask()
    await open(40)
    expect(seen).toEqual({ shown: true })
    const [first, second] = app.chain.attempts
    expect(second! - first!).toBe(PROOF_MS + 5_000)
  })

  it("ends once two attempts failed", async () => {
    const fate = { at: "proof", how: "failed" } as const
    const app = await owing(fate, fate)
    const seen = app.ask()
    await open(24)
    expect(seen).toEqual({})
    await open(2)
    expect(seen).toEqual({ code: "deposit.broadcastFailed" })
    expect(app.chain.attempts).toHaveLength(2)
  })

  it("ends after two minutes at one step, whatever time the app was away", async () => {
    const app = await owing({ at: "proof", how: "hung" })
    const seen = app.ask()
    await open(60)
    await app.away(600_000)
    await open(58)
    expect(seen).toEqual({})
    await open(4)
    expect(seen).toEqual({ code: "deposit.broadcastFailed" })
  })

  it("gives the proof its own two minutes after a payment ahead of it", async () => {
    const app = await owing()
    app.paying.set(true)
    const seen = app.ask()
    await open(115)
    app.paying.set(false)
    await open(30)
    expect(seen).toEqual({ shown: true })
  })
})

describe("the wait for an announcement in a block, while the wallet's private data catches up", () => {
  const catching = async () => {
    const app = await owing()
    app.chain.times.catchUp = 20_000
    return app
  }

  it("shows the address on the node's answer, 20 seconds before the page's records say so", async () => {
    const app = await catching()
    const seen = app.ask()
    await open(19)
    expect(app.chain.landed()).toEqual([])
    expect(seen).toEqual({})
    await open(2)
    expect(app.chain.landed()).toEqual([ADDRESS])
    expect(seen).toEqual({ shown: true })
    expect(app.holds).toEqual(HELD)
    expect(app.recorded()).toBe(false)
    await open(20)
    expect(app.recorded()).toBe(true)
  })

  it("shows it as the app comes back, when the node answered while the app was away", async () => {
    const app = await catching()
    const seen = app.ask()
    await open(11)
    await app.away(14_000)
    await open(0)
    expect(seen).toEqual({ shown: true })
    expect(app.recorded()).toBe(false)
  })

  it("shows it again at once, and announces it once", async () => {
    const app = await catching()
    app.ask()
    await open(21)
    const again = app.ask()
    await open(0)
    expect(again).toEqual({ shown: true })
    await open(40)
    expect(app.chain.attempts).toHaveLength(1)
    expect(app.recorded()).toBe(true)
  })

  it("announces the next address once the first one's send ended, and each once", async () => {
    const app = await catching()
    app.ask()
    await open(21)
    await app.owe(OTHER)
    const next = app.ask(OTHER)
    await open(18)
    expect(app.chain.attempts).toHaveLength(1)
    // Its own transaction is sent, and in no block yet.
    await open(13)
    expect(app.chain.attempts).toHaveLength(2)
    expect(next).toEqual({})
    await open(12)
    expect(next).toEqual({ shown: true })
    expect(app.chain.landed()).toEqual([ADDRESS, OTHER])
    expect(app.chain.attempts).toHaveLength(2)
  })
})
