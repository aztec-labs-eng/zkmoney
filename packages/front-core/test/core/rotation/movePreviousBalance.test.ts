import { TxStatus } from "@aztec-labs/stdlib/tx"
import { MAX_TX_LIFETIME_MS } from "@obsidion/core/constants"
import type { SpendShape, TxHashCallback } from "@obsidion/sdk"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { txOutcome, type TxOutcome } from "../../../src/core/rotation/backupRotationFlow"
import {
  movePreviousBalance,
  PREVIOUS_MOVE_POLL_MS,
  type PreviousMoveDeps,
} from "../../../src/core/rotation/movePreviousBalance"
import { word } from "../../__test-helpers__/backupRotation"

const DAI = 10n ** 18n
const DUST = 10n ** 16n
const START = 10_000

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
interface World {
  clock: { t: number }
  shape: SpendShape
  outcomes: Map<string, TxOutcome>
  /** One runs on each wait, in order; with none left the run is cancelled. */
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

function harness(over: Partial<World> = {}) {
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
  const deps: PreviousMoveDeps = {
    shape: vi.fn(async () => world.shape),
    cap: 2n * DAI,
    dust: DUST,
    send: vi.fn(async (amount: bigint, onTxHash: TxHashCallback, signal: AbortSignal) => {
      await world.prepare?.()
      if (signal.aborted) throw new Error("aborted")
      world.log.push(`sign ${dai(amount)}`)
      if (world.refuse) throw world.refuse
      const txHash = hash(++world.hashes)
      if (world.noHash) return
      await onTxHash(txHash, { expiresAtMs: world.expiresAtMs ?? world.clock.t + 60_000 })
      world.outcomes.set(txHash, PENDING)
      world.log.push(`sent ${dai(amount)}`)
      if (world.afterHash) throw world.afterHash
    }),
    outcome: vi.fn(async (txHash: string) => world.outcomes.get(txHash) ?? PENDING),
    destinationOk: vi.fn(async () => world.destinationOk),
    sleep: vi.fn(async (ms: number) => {
      world.clock.t += ms
      const next = world.waits.shift()
      if (next) await next()
      else controller.abort()
    }),
    now: () => world.clock.t,
  }
  return { deps, world, controller }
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
      "sign 2",
      "sent 2",
      "proposed",
      "checkpointed",
      "sign 1",
      "sent 1",
      "final",
    ])
    expect(deps.destinationOk).toHaveBeenCalledTimes(2)
    expect(deps.sleep).toHaveBeenCalledWith(PREVIOUS_MOVE_POLL_MS)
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
    expect(world.log).toEqual(["sign 1", "sent 1", "waited", "checkpointed"])
    expect(deps.shape).toHaveBeenCalledTimes(2)
  })

  it.each([
    ["dead", { kind: "dead" } as TxOutcome],
    ["reverted", { kind: "reverted" } as TxOutcome],
    ["reverted at a checkpoint", included(true, "reverted")],
  ])("cuts the next chunk from the live shape once its chunk is %s", async (_, outcome) => {
    const { deps, world, controller } = harness({ shape: notes(1n * DAI) })
    world.waits = [
      () => void world.outcomes.set(hash(1), outcome),
      () => {
        world.outcomes.set(hash(2), MINED)
        world.shape = notes()
      },
    ]
    expect(await movePreviousBalance(deps, controller.signal)).toEqual(DONE)
    expect(world.log).toEqual(["sign 1", "sent 1", "sign 1", "sent 1"])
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

  it("stops while a chunk is in flight, sending nothing more", async () => {
    const { deps, controller } = harness({ shape: notes(2n * DAI, 1n * DAI) })
    expect(await movePreviousBalance(deps, controller.signal)).toEqual(STOPPED)
    expect(deps.send).toHaveBeenCalledTimes(1)
  })

  it("on an aborted signal reads nothing and sends nothing", async () => {
    const { deps, controller } = harness({ shape: notes(1n * DAI) })
    controller.abort()
    expect(await movePreviousBalance(deps, controller.signal)).toEqual(STOPPED)
    expect(deps.shape).not.toHaveBeenCalled()
    expect(deps.send).not.toHaveBeenCalled()
  })

  it("fails the run when the send throws after its hash, sending nothing more", async () => {
    const { deps, controller } = harness({
      shape: notes(2n * DAI, 1n * DAI),
      afterHash: new Error("node unreachable"),
    })
    await expect(movePreviousBalance(deps, controller.signal)).rejects.toThrow("node unreachable")
    expect(deps.send).toHaveBeenCalledTimes(1)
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
  it("caps a far-future expiry, so a transaction that never lands ends dead", async () => {
    let finalizedAt = 0
    const node = {
      getTxReceipt: vi.fn(async () => ({ status: TxStatus.DROPPED })),
      finalizedTimestampMs: vi.fn(async () => finalizedAt),
    }
    const { deps, world, controller } = harness({
      shape: notes(1n * DAI),
      expiresAtMs: 10 ** 15,
    })
    deps.outcome = vi.fn((txHash: string, expiresAtMs: number) =>
      txOutcome(node, txHash, expiresAtMs, world.clock.t),
    )
    const capped = START + MAX_TX_LIFETIME_MS
    world.waits = [
      () => {
        world.clock.t = capped + 1
        finalizedAt = capped + 1
        world.shape = notes()
      },
    ]
    expect(await movePreviousBalance(deps, controller.signal)).toEqual(DONE)
    expect(deps.outcome).toHaveBeenCalledTimes(2)
    for (const call of vi.mocked(deps.outcome).mock.calls) expect(call[1]).toBe(capped)
  })

  it("keeps an expiry inside the transaction's lifetime as reported", async () => {
    const { deps, controller } = harness({ shape: notes(1n * DAI), expiresAtMs: START + 1_000 })
    await movePreviousBalance(deps, controller.signal)
    expect(deps.outcome).toHaveBeenCalledWith(hash(1), START + 1_000)
  })
})
