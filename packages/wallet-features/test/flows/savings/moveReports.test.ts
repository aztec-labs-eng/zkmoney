import { describe, expect, it } from "vitest"
import type { Hex } from "viem"
import type { DeploymentHoldings } from "@obsidion/core/oxide"
import {
  createMoveStore,
  memoryBackend,
  openDatabase,
  startRuntime,
  type BuiltMove,
  type MoveEvent,
  type MoveStore,
  type ReplayedMove,
} from "@obsidion/front-core/headless"
import { moveReports, SAVINGS_MOVE_COMPLETED } from "../../../src/flows/savings/moveReports"
import { sessions } from "../../../../front-core/test/engine/taskTable"

/** When the session under test began: a move that landed earlier is not its to report. */
const SESSION_START = 10_000

const SKY = "fea-sky-c43bd418"
/** The deployment's holdings: Sky's, whose moves run on either rail, and a vault's. */
const DEPLOYED = {
  holdings: [
    { id: SKY, rail: "skyEscrow" },
    { id: "steakhouse-usdc", rail: "executor" },
  ],
} as unknown as DeploymentHoldings

const facts = {
  holdingId: "steakhouse-usdc",
  rail: "executor",
  destination: `0x${"0e".repeat(20)}`,
  direction: "in",
  amount: 5_000_000n,
  nonce: `0x${"01".repeat(32)}`,
  recipientCommitment: `0x${"0c".repeat(32)}`,
  scanFrom: 7n,
  startTime: 1_000,
} as const

const built = (id: string, over: Partial<BuiltMove> = {}): BuiltMove =>
  ({
    ...facts,
    id,
    quote: {
      routed: 98n,
      relayerTip: 2n,
      conversionOut: 98n,
      conversionMinOut: 97n,
      expectedOut: 96n,
      minOut: 95n,
      withdrawalFee: 0n,
    },
    withdrawalLocalId: id,
    ...over,
  } as BuiltMove)

const tx = `0x${"0d".repeat(32)}` as Hex
/** A move's way from its mined burn to its claim at `at`. */
const landing = (at: number): MoveEvent[] => [
  { type: "burnMined" },
  { type: "released", txHash: tx },
  { type: "depositSeen", txHash: tx, deposit: { inboxIndex: 3n, amount: 90n, at } },
  { type: "claimed", at },
]

/** A move rebuilt from its burn on chain, which carries no quote. */
const replayed = (id: string): ReplayedMove => ({
  ...facts,
  id,
  phase: "burned",
  withdrawalId: `0x${"77".repeat(32)}`,
  replayedFrom: "0x0b",
})

async function play(moves: MoveStore, id: string, events: readonly MoveEvent[]) {
  for (const event of events) await moves.apply(id, event)
}

/** A session's reports over `moves`, begun at `start`, and what they sent. */
function session(
  moves: MoveStore,
  start: number,
  read: () => Promise<DeploymentHoldings> = async () => DEPLOYED,
) {
  const sent: [string, unknown][] = []
  const runtime = sessions(startRuntime)
  runtime.tasks.push(
    moveReports({
      moves,
      holdings: { read },
      telemetry: { event: (name, props) => void sent.push([name, props]) },
      now: () => start,
    }),
  )
  runtime.start()
  return { sent, end: runtime.end }
}

const intoVault = [SAVINGS_MOVE_COMPLETED, { direction: "in", vault: "steakhouse-usdc" }]

describe("moveReports", () => {
  it("reports each move this device made once, as it lands, with its direction and vault", async () => {
    const moves = createMoveStore(openDatabase(memoryBackend()))
    const skyEscrow = {
      holdingId: SKY,
      rail: "skyEscrow",
      escrow: { factory: `0x${"0f".repeat(20)}`, address: `0x${"0a".repeat(20)}`, tip: 1n },
    } as Partial<BuiltMove>
    for (const [id, over] of [
      ["into-sky", { holdingId: SKY }],
      ["into-sky-escrow", skyEscrow],
      ["out-of-vault", { direction: "out" }],
      ["into-vault", {}],
      ["reopened", {}],
    ] as const)
      await moves.apply(id, { type: "built", record: built(id, over) })
    // This device read its burn as failed, and a replay found it on chain after all.
    await moves.apply("reopened", { type: "failed", failure: { code: "unknown" }, at: 2_000 })
    await moves.apply("reopened", { type: "replayed", record: replayed("reopened") })
    const first = session(moves, SESSION_START)
    await play(moves, "into-sky", landing(SESSION_START + 1))
    await play(moves, "into-sky-escrow", landing(SESSION_START + 1))
    await play(moves, "out-of-vault", landing(SESSION_START + 2))
    await play(moves, "into-vault", landing(SESSION_START + 3))
    await play(moves, "reopened", landing(SESSION_START + 4).slice(1))
    await expect
      .poll(() => first.sent)
      .toEqual([
        [SAVINGS_MOVE_COMPLETED, { direction: "in", vault: "sky" }],
        [SAVINGS_MOVE_COMPLETED, { direction: "in", vault: "sky" }],
        [SAVINGS_MOVE_COMPLETED, { direction: "out", vault: "steakhouse-usdc" }],
        intoVault,
        intoVault,
      ])
    first.end()

    // The next session reports only what lands in it.
    await moves.apply("next", { type: "built", record: built("next") })
    const next = session(moves, SESSION_START + 5)
    await play(moves, "next", landing(SESSION_START + 6))
    await expect.poll(() => next.sent).toEqual([intoVault])
    next.end()
  })

  it("never reports a move that failed, went back to L1, never went out, landed before the session, came from another device, or swapped vaults", async () => {
    const moves = createMoveStore(openDatabase(memoryBackend()))
    const at = SESSION_START + 1
    const ended: [string, MoveEvent[]][] = [
      ["failed", [{ type: "failed", failure: { code: "unknown" }, at }]],
      ["recovered", [{ type: "recovered", txHash: tx, to: `0x${"e1".repeat(20)}`, at }]],
      ["dropped", [{ type: "dropped", at }]],
      ["landed earlier", landing(SESSION_START - 1)],
    ]
    for (const [id, events] of ended) {
      await moves.apply(id, { type: "built", record: built(id) })
      await play(moves, id, events)
    }
    await moves.apply("replayed", { type: "replayed", record: replayed("replayed") })
    for (const [id, over] of [
      ["swap", { direction: "out", intoHoldingId: SKY }],
      ["control", {}],
    ] as const)
      await moves.apply(id, { type: "built", record: built(id, over) })
    const { sent, end } = session(moves, SESSION_START)
    await play(moves, "replayed", landing(at).slice(1))
    await play(moves, "swap", landing(at))
    await play(moves, "control", landing(at))
    await expect.poll(() => sent).toEqual([intoVault])
    expect((await moves.get("replayed"))?.phase).toBe("claimed")
    expect((await moves.get("swap"))?.phase).toBe("claimed")
    end()
  })

  it("reports a move whose holdings read failed once the next move lands", async () => {
    const moves = createMoveStore(openDatabase(memoryBackend()))
    let reads = 0
    const read = async () => {
      if (reads++ === 0) throw new Error("deployment unread")
      return DEPLOYED
    }
    for (const id of ["into-sky", "into-vault"])
      await moves.apply(id, {
        type: "built",
        record: built(id, id === "into-sky" ? { holdingId: SKY } : {}),
      })
    const { sent, end } = session(moves, SESSION_START, read)
    await play(moves, "into-sky", landing(SESSION_START + 1))
    await expect.poll(() => reads).toBe(1)
    await play(moves, "into-vault", landing(SESSION_START + 2))
    await expect
      .poll(() => sent)
      .toEqual([[SAVINGS_MOVE_COMPLETED, { direction: "in", vault: "sky" }], intoVault])
    end()
  })
})
