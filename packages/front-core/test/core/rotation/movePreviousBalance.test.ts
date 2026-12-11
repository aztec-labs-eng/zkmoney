import { TxStatus } from "@aztec-labs/stdlib/tx"
import { MAX_TX_LIFETIME_MS } from "@obsidion/core/constants"
import type { SpendShape, TxHashCallback } from "@obsidion/sdk"
import { describe, expect, it, vi } from "vitest"
import { txOutcome, type TxOutcome } from "../../../src/core/rotation/backupRotationFlow"
import {
  chunkSettled,
  movePreviousBalance,
  takeBackPreviousLinks,
  type PreviousLinksDeps,
  type PreviousMoveDeps,
} from "../../../src/core/rotation/movePreviousBalance"
import { openDatabase } from "../../../src/engine/store/database"
import { WalletError } from "../../../src/engine/errors"
import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import {
  createSavedPreviousAccount,
  type PreviousAccountMove,
} from "../../../src/engine/account/savedPreviousAccount"
import {
  createOperations,
  operationIndex,
  withOperation,
} from "../../../src/engine/operations/operations"
import { loadRecords } from "../../../src/engine/store/persistentStore"
import { word } from "../../__test-helpers__/backupRotation"

const DAI = 10n ** 18n
const DUST = 10n ** 16n
const START = 10_000
const ONE_KEY = `0x${"11".repeat(32)}`
const TWO_KEY = `0x${"22".repeat(32)}`
const OTHER = `0x${"33".repeat(32)}`

const DONE = { kind: "done" }
const STOPPED = { kind: "stopped" }
const PENDING: TxOutcome = { kind: "pending" }
const MINED: TxOutcome = { kind: "mined" }
const included = (
  checkpointed: boolean,
  effect: "success" | "reverted" = "success",
): TxOutcome => ({
  kind: "included",
  blockNumber: 9,
  blockHash: "0xb9",
  effect,
  checkpointed,
})

const hash = (n: number) => word(0x100 + n)
const notes = (...amounts: bigint[]): SpendShape => ({
  notes: amounts,
  depositTotal: 0n,
  balance: amounts.reduce((total, amount) => total + amount, 0n),
})
const chunk = (
  operationId: string,
  over: Partial<PreviousAccountMove> = {},
): PreviousAccountMove => ({
  destination: TWO_KEY,
  operationId,
  expiresAtMs: START + 60_000,
  amount: DAI,
  ...over,
})

interface World {
  clock: { t: number }
  shape: SpendShape
  outcomes: Map<string, TxOutcome>
  /** One runs between two reads of a chunk, in order; with none left the run is cancelled. */
  waits: Array<() => void | Promise<void>>
  log: string[]
  hashes: number
  destinationOk: boolean
  /** The send's preparation, before it asks to sign. */
  prepare?: () => Promise<void>
  refuse?: Error
  afterHash?: Error
  noHash?: boolean
  expiresAtMs?: number
}

const dai = (amount: bigint) => `${Number(amount) / 1e18}`

function harness(over: Partial<World> = {}, backend = memoryBackend()) {
  const world: World = {
    clock: { t: START },
    shape: notes(),
    outcomes: new Map(),
    waits: [],
    log: [],
    hashes: 0,
    destinationOk: true,
    ...over,
  }
  const controller = new AbortController()
  const db = openDatabase(backend)
  const operations = createOperations({ db, now: () => world.clock.t })
  const saved = createSavedPreviousAccount({ db, operations })
  const read = vi.fn(
    async (txHash: string, _expiresAtMs: number): Promise<TxOutcome> =>
      world.outcomes.get(txHash) ?? PENDING,
  )
  const deps: PreviousMoveDeps = {
    saved,
    operations,
    address: ONE_KEY,
    destination: TWO_KEY,
    shape: vi.fn(async () => world.shape),
    cap: 2n * DAI,
    dust: DUST,
    // As the runner runs it: the hash is on the chunk's Operation before `onTxHash`.
    send: vi.fn(
      async (
        amount: bigint,
        operationId: string,
        onTxHash: TxHashCallback,
        signal: AbortSignal,
      ) => {
        await world.prepare?.()
        if (signal.aborted) throw new Error("aborted")
        world.log.push(`sign ${dai(amount)}`)
        if (world.refuse) throw world.refuse
        const txHash = hash(++world.hashes)
        if (world.noHash) return
        await sent(operations, operationId, txHash)
        await onTxHash(txHash, { expiresAtMs: world.expiresAtMs ?? world.clock.t + 60_000 })
        world.outcomes.set(txHash, PENDING)
        world.log.push(`sent ${dai(amount)}`)
        if (world.afterHash) throw world.afterHash
      },
    ),
    settled: vi.fn(async (txHash: string, expiresAtMs: number, signal: AbortSignal) => {
      for (;;) {
        const outcome = await read(txHash, expiresAtMs)
        if (chunkSettled(outcome)) return outcome
        if (signal.aborted) return undefined
        const next = world.waits.shift()
        if (!next) return void controller.abort()
        await next()
      }
    }),
    destinationOk: vi.fn(async () => world.destinationOk),
    now: () => world.clock.t,
  }
  return { deps, world, controller, saved, operations, backend, read }
}

type Run = ReturnType<typeof harness>

/** Operation `operationId` begun and `sent` with `txHash`, then left to the chain. */
async function sent(operations: Run["operations"], operationId: string, txHash: string) {
  await operations.begin({ operationId, flow: "backup-move", summary: "" })
  await operations.apply(operationId, { type: "sent", txHash })
  operations.release(operationId)
}

const stored = (run: Pick<Run, "saved">) => run.saved.move(ONE_KEY)
/** The hash on the saved chunk's Operation. */
const storedHash = async (run: Pick<Run, "saved" | "operations">) => {
  const move = await stored(run)
  return (
    move && withOperation(move, operationIndex(await loadRecords(run.operations.view))).op?.txHash
  )
}
/** A chunk saved in flight, its Operation sent with `txHash`. */
const seed = async (
  run: Pick<Run, "saved" | "operations">,
  txHash = hash(9),
  over: Partial<PreviousAccountMove> = {},
) => {
  const move = chunk(`send-${txHash}`, over)
  await sent(run.operations, move.operationId, txHash)
  await run.saved.saveMove(ONE_KEY, move)
  return move
}

describe("movePreviousBalance", () => {
  it("sends one chunk, waits for its checkpoint, then sends the next, and ends done", async () => {
    const { deps, world, controller } = harness({ shape: notes(2n * DAI, 1n * DAI) })
    world.waits = [
      () => {
        world.log.push("proposed")
        world.outcomes.set(hash(1), included(false))
      },
      () => {
        world.log.push("checkpointed")
        world.outcomes.set(hash(1), included(true))
        world.shape = notes(1n * DAI)
      },
      () => {
        world.log.push("final")
        world.outcomes.set(hash(2), MINED)
        world.shape = notes()
      },
    ]
    expect(await movePreviousBalance(deps, controller.signal)).toEqual(DONE)
    expect(world.log).toEqual([
      // eslint-disable-next-line no-restricted-syntax -- ZKM-1712
      "sign 2",
      // eslint-disable-next-line no-restricted-syntax -- ZKM-1712
      "sent 2",
      "proposed",
      "checkpointed",
      // eslint-disable-next-line no-restricted-syntax -- ZKM-1712
      "sign 1",
      // eslint-disable-next-line no-restricted-syntax -- ZKM-1712
      "sent 1",
      "final",
    ])
    expect(deps.destinationOk).toHaveBeenCalledTimes(2)
  })

  it("checks the destination again before each chunk", async () => {
    const { deps, world, controller } = harness({ shape: notes(2n * DAI, 1n * DAI) })
    world.waits = [
      () => {
        world.outcomes.set(hash(1), MINED)
        world.shape = notes(1n * DAI)
        world.destinationOk = false
      },
    ]
    expect(await movePreviousBalance(deps, controller.signal)).toEqual({
      kind: "refused",
      reason: "destination",
      amount: DAI,
    })
    expect(deps.send).toHaveBeenCalledTimes(1)
  })

  it("ends done with nothing sent when the balance is below the dust floor", async () => {
    const { deps, controller } = harness({ shape: notes(DUST - 1n) })
    expect(await movePreviousBalance(deps, controller.signal)).toEqual(DONE)
    expect(deps.send).not.toHaveBeenCalled()
    expect(deps.destinationOk).not.toHaveBeenCalled()
  })

  it.each([
    ["pending", PENDING],
    ["included without a checkpoint", included(false)],
    ["included and reverted without a checkpoint", included(false, "reverted")],
    ["unreadable", { kind: "unknown" } as TxOutcome],
  ])("reads no shape and asks for no signature while its chunk is %s", async (_, outcome) => {
    const { deps, world, controller } = harness({ shape: notes(1n * DAI) })
    world.waits = [
      () => {
        world.log.push("waited")
        world.outcomes.set(hash(1), outcome)
      },
      () => {
        world.log.push("checkpointed")
        world.outcomes.set(hash(1), included(true))
        world.shape = notes()
      },
    ]
    expect(await movePreviousBalance(deps, controller.signal)).toEqual(DONE)
    // eslint-disable-next-line no-restricted-syntax -- ZKM-1712
    expect(world.log).toEqual(["sign 1", "sent 1", "waited", "checkpointed"])
    expect(deps.shape).toHaveBeenCalledTimes(2)
  })

  it.each([
    ["dead", { kind: "dead" } as TxOutcome],
    ["reverted", { kind: "reverted" } as TxOutcome],
    ["reverted at a checkpoint", included(true, "reverted")],
  ])("cuts the next chunk from the live shape once its chunk is %s", async (_, outcome) => {
    const run = harness({ shape: notes(1n * DAI) })
    const { deps, world, controller } = run
    world.waits = [
      () => void world.outcomes.set(hash(1), outcome),
      () => {
        world.outcomes.set(hash(2), MINED)
        world.shape = notes()
      },
    ]
    expect(await movePreviousBalance(deps, controller.signal)).toEqual(DONE)
    // eslint-disable-next-line no-restricted-syntax -- ZKM-1712
    expect(world.log).toEqual(["sign 1", "sent 1", "sign 1", "sent 1"])
    expect(await stored(run)).toBeUndefined()
  })

  it("resolves a chunk a reload left in flight before it plans", async () => {
    const backend = memoryBackend()
    await seed(harness({}, backend))
    const { deps, world, controller } = harness({ shape: notes(1n * DAI) }, backend)
    world.outcomes.set(hash(9), MINED)
    world.waits = [
      () => {
        world.outcomes.set(hash(1), MINED)
        world.shape = notes()
      },
    ]
    expect(await movePreviousBalance(deps, controller.signal)).toEqual(DONE)
    expect(deps.settled).toHaveBeenNthCalledWith(1, hash(9), START + 60_000, controller.signal)
    expect(vi.mocked(deps.settled).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(deps.shape).mock.invocationCallOrder[0]!,
    )
    expect(deps.send).toHaveBeenCalledTimes(1)
  })

  it("resolves a chunk an earlier session sent elsewhere by its hash, then refuses with no new send", async () => {
    const run = harness({ shape: notes(1n * DAI) })
    await seed(run, hash(9), { destination: OTHER })
    run.world.waits = [() => void run.world.outcomes.set(hash(9), MINED)]
    expect(await movePreviousBalance(run.deps, run.controller.signal)).toEqual({
      kind: "refused",
      reason: "destination",
      amount: DAI,
    })
    expect(run.deps.settled).toHaveBeenCalledTimes(1)
    expect(run.deps.send).not.toHaveBeenCalled()
    expect(run.deps.shape).not.toHaveBeenCalled()
    expect(await stored(run)).toBeUndefined()
  })

  it("counts a saved chunk whose Operation the sweep took as settled, reading nothing", async () => {
    const run = harness({ shape: notes() })
    const move = await seed(run)
    await run.operations.apply(move.operationId, {
      type: "settled",
      txHash: hash(9),
      at: run.world.clock.t,
    })
    await run.operations.sweep(0, run.world.clock.t + 31 * 86_400_000)
    expect(await storedHash(run)).toBeUndefined()
    expect(await movePreviousBalance(run.deps, run.controller.signal)).toEqual(DONE)
    expect(run.deps.settled).not.toHaveBeenCalled()
    expect(await stored(run)).toBeUndefined()
  })

  it("stops with nothing sent when cancelled while the send prepares", async () => {
    const { deps, world, controller } = harness({ shape: notes(1n * DAI) })
    world.prepare = async () => {
      await Promise.resolve()
      controller.abort()
    }
    expect(await movePreviousBalance(deps, controller.signal)).toEqual(STOPPED)
    expect(deps.send).toHaveBeenCalledTimes(1)
    expect(world.log).toEqual([])
  })

  it("stops while a chunk is in flight and keeps it", async () => {
    const run = harness({ shape: notes(2n * DAI, 1n * DAI) })
    expect(await movePreviousBalance(run.deps, run.controller.signal)).toEqual(STOPPED)
    expect(run.deps.send).toHaveBeenCalledTimes(1)
    expect(await stored(run)).toMatchObject({ destination: TWO_KEY, amount: 2n * DAI })
    expect(await storedHash(run)).toBe(hash(1))
  })

  it("on an aborted signal reads a saved chunk once and keeps it, and with none sends nothing", async () => {
    const run = harness({ shape: notes(1n * DAI) })
    run.controller.abort()
    const move = await seed(run)
    expect(await movePreviousBalance(run.deps, run.controller.signal)).toEqual(STOPPED)
    expect(run.deps.settled).toHaveBeenCalledTimes(1)
    expect(await stored(run)).toEqual(move)
    await run.saved.clearMove(ONE_KEY, move.operationId)
    expect(await movePreviousBalance(run.deps, run.controller.signal)).toEqual(STOPPED)
    expect(run.deps.shape).not.toHaveBeenCalled()
    expect(run.deps.send).not.toHaveBeenCalled()
  })

  it("stops the send when the chunk cannot be saved, and the next run plans again", async () => {
    const run = harness({ shape: notes(1n * DAI) })
    await stored(run)
    run.backend.failing.commits = true
    await expect(movePreviousBalance(run.deps, run.controller.signal)).rejects.toBeInstanceOf(
      WalletError,
    )
    // eslint-disable-next-line no-restricted-syntax -- ZKM-1712
    expect(run.world.log).toEqual(["sign 1"])
    run.backend.failing.commits = false
    run.world.waits = [
      () => {
        run.world.outcomes.set(hash(2), MINED)
        run.world.shape = notes()
      },
    ]
    expect(await movePreviousBalance(run.deps, run.controller.signal)).toEqual(DONE)
    // eslint-disable-next-line no-restricted-syntax -- ZKM-1712
    expect(run.world.log).toEqual(["sign 1", "sign 1", "sent 1"])
  })

  it("keeps a chunk whose send threw after it was saved, and resolves it by hash next time", async () => {
    const run = harness({ shape: notes(1n * DAI), afterHash: new Error("node unreachable") })
    await expect(movePreviousBalance(run.deps, run.controller.signal)).rejects.toThrow(
      // eslint-disable-next-line no-restricted-syntax -- ZKM-1712
      "node unreachable",
    )
    expect(await storedHash(run)).toBe(hash(1))
    run.world.afterHash = undefined
    run.world.waits = [
      () => {
        run.world.outcomes.set(hash(1), MINED)
        run.world.shape = notes()
      },
    ]
    expect(await movePreviousBalance(run.deps, run.controller.signal)).toEqual(DONE)
    expect(run.deps.send).toHaveBeenCalledTimes(1)
  })

  it("ends refused with the chunk's amount on a spend refusal", async () => {
    const { deps, controller } = harness({
      shape: notes(2n * DAI, 1n * DAI),
      refuse: new Error("simulation failed", { cause: new Error("Balance too low") }),
    })
    expect(await movePreviousBalance(deps, controller.signal)).toEqual({
      kind: "refused",
      reason: "spend",
      amount: 2n * DAI,
    })
  })

  it("rethrows a send that fails before its hash for another reason", async () => {
    const { deps, controller } = harness({
      shape: notes(1n * DAI),
      refuse: new Error("The passkey prompt was dismissed"),
    })
    await expect(movePreviousBalance(deps, controller.signal)).rejects.toThrow("dismissed")
  })

  it("cuts a smaller first chunk under a cap of half the refused amount", async () => {
    const { deps, world, controller } = harness({
      shape: notes(2n * DAI),
      refuse: new Error("Balance too low"),
    })
    const refused = await movePreviousBalance(deps, controller.signal)
    expect(refused).toEqual({ kind: "refused", reason: "spend", amount: 2n * DAI })
    world.refuse = undefined
    const amount = refused.kind === "refused" ? refused.amount : 0n
    expect(await movePreviousBalance({ ...deps, cap: amount / 2n }, controller.signal)).toEqual(
      STOPPED,
    )
    // eslint-disable-next-line no-restricted-syntax -- ZKM-1712
    expect(world.log).toEqual(["sign 2", "sign 1", "sent 1"])
  })

  it("refuses before any send when the destination check fails", async () => {
    const { deps, world, controller } = harness({
      shape: notes(1n * DAI),
      destinationOk: false,
    })
    expect(await movePreviousBalance(deps, controller.signal)).toEqual({
      kind: "refused",
      reason: "destination",
      amount: DAI,
    })
    expect(deps.send).not.toHaveBeenCalled()
    expect(world.log).toEqual([])
  })

  it("ends a run whose send returned without a hash, sending nothing more", async () => {
    const { deps, controller } = harness({ shape: notes(1n * DAI), noHash: true })
    await expect(movePreviousBalance(deps, controller.signal)).rejects.toMatchObject({
      code: "invariant",
    })
    expect(deps.send).toHaveBeenCalledTimes(1)
  })
})

describe("the chunk's expiry", () => {
  it("caps a far-future expiry when saved, so a chunk that never lands ends dead after a reload", async () => {
    let finalizedAt = 0
    const node = {
      getTxReceipt: vi.fn(async () => ({ status: TxStatus.DROPPED })),
      finalizedTimestampMs: vi.fn(async () => finalizedAt),
    }
    const readAt = (run: Run) =>
      run.read.mockImplementation((txHash, expiresAtMs) =>
        txOutcome(node, txHash, expiresAtMs, run.world.clock.t),
      )
    const run = harness({ shape: notes(1n * DAI), expiresAtMs: 10 ** 15 })
    readAt(run)
    run.world.waits = [() => undefined]
    expect(await movePreviousBalance(run.deps, run.controller.signal)).toEqual(STOPPED)
    const capped = START + MAX_TX_LIFETIME_MS
    expect((await stored(run))?.expiresAtMs).toBe(capped)

    const reloaded = harness({ shape: notes() }, run.backend)
    readAt(reloaded)
    reloaded.world.clock.t = capped + 1
    finalizedAt = capped + 1
    expect(await movePreviousBalance(reloaded.deps, reloaded.controller.signal)).toEqual(DONE)
    expect(await stored(reloaded)).toBeUndefined()
  })

  it("keeps an expiry inside the transaction's lifetime as reported", async () => {
    const run = harness({ shape: notes(1n * DAI), expiresAtMs: START + 1_000 })
    await movePreviousBalance(run.deps, run.controller.signal)
    expect((await stored(run))?.expiresAtMs).toBe(START + 1_000)
  })
})

describe("a saved chunk that does not read", () => {
  it("stops a move rather than reading no chunk in flight", async () => {
    const backend = memoryBackend()
    await seed(harness({}, backend))
    const [key] = [...backend.entries.keys()].filter((k) => k.startsWith("acct/previousAccount/"))
    backend.entries.set(key, JSON.stringify({ id: "previous", address: ONE_KEY, move: {} }))
    const { deps, controller } = harness({ shape: notes(1n * DAI) }, backend)
    await expect(movePreviousBalance(deps, controller.signal)).rejects.toBeInstanceOf(WalletError)
    expect(deps.send).not.toHaveBeenCalled()
  })
})

describe("takeBackPreviousLinks", () => {
  type Answer = Awaited<ReturnType<PreviousLinksDeps["refundable"]>>
  /** Links by the chain's answer for each; `refuse` fails a link's refund before it leaves. */
  const takeBack = async (
    answers: Record<string, Answer>,
    { refuse = {}, settles = true }: { refuse?: Record<string, Error>; settles?: boolean } = {},
  ) => {
    const log: string[] = []
    let sent = 0
    const deps: PreviousLinksDeps = {
      links: async () => Object.keys(answers),
      refundable: async (link) => answers[link]!,
      refund: async (link, _operationId, onTxHash) => {
        if (refuse[link]) throw refuse[link]
        await onTxHash(hash(++sent), { expiresAtMs: START + 60_000 })
        log.push(`refund:${link}`)
      },
      settled: async (txHash) => {
        log.push(`settled:${txHash}`)
        return settles ? MINED : undefined
      },
      now: () => START,
    }
    return { result: await takeBackPreviousLinks(deps, new AbortController().signal), log }
  }

  it("refunds each link the chain lets go now, each settled before the next", async () => {
    const { result, log } = await takeBack({
      a: "now",
      b: "later",
      c: "spent",
      d: "spending",
      e: "now",
    })
    expect(result).toEqual(DONE)
    expect(log).toEqual(["refund:a", `settled:${hash(1)}`, "refund:e", `settled:${hash(2)}`])
  })

  it("leaves a link whose refund the escrow refuses before it leaves, and fails on any other error", async () => {
    const refuse = {
      a: new WalletError("paylink.alreadySpent"),
      b: new WalletError("paylink.windowClosed"),
    }
    const { result, log } = await takeBack({ a: "now", b: "now", c: "now" }, { refuse })
    expect(result).toEqual(DONE)
    expect(log).toEqual(["refund:c", `settled:${hash(1)}`])
    const down = new Error("prover down")
    await expect(takeBack({ a: "now" }, { refuse: { a: down } })).rejects.toBe(down)
  })

  it("stops while a refund it sent has yet to settle, sending no other", async () => {
    const { result, log } = await takeBack({ a: "now", b: "now" }, { settles: false })
    expect(result).toEqual(STOPPED)
    expect(log).toEqual(["refund:a", `settled:${hash(1)}`])
  })
})
