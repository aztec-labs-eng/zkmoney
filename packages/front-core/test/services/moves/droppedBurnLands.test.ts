// @vitest-environment node
// A move whose burn a node answers dropped, as one does for any tx it does not hold: the device
// that made it keeps the move moving, and claims its deposit once the burn lands.
import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { TxInFlightError } from "@obsidion/core/errors"
import { TxStatus } from "@aztec-labs/stdlib/tx"
import type { Hex } from "viem"
import { CLOCK_SKEW_MARGIN_MS } from "@obsidion/core/constants"
import { selectMoveState } from "../../../src/engine/moves/moveState"
import type { MoveRecord } from "../../../src/engine/moves/moveTransition"
import { memoryStore } from "../../../src/engine/store/store"
import {
  revivePendingWithdrawal,
  withdrawalStepper,
  type WithdrawalTrackerNode,
} from "../../../src/engine/withdrawals/withdrawalTracker"
import { DAI_PORTAL, IN_FLIGHT_LIFE_MS, SKY_HOLDING, SUSDS_PORTAL, VAULT_HOLDING } from "./fixtures"
import {
  endAsOlderBuild,
  moveWorld,
  runRoute,
  runVaultRoute,
  type MoveWorld,
  type WorldOptions,
} from "./moveWorld"

const VAULT_AMOUNT = 1_000n * 10n ** 18n

/** Each kind of move, as the device that makes it sends it, and what claims its deposit. */
const MOVES = {
  in: {
    world: {},
    send: (world: MoveWorld) => world.service.add(SKY_HOLDING.id, 100n, "op-1"),
    source: SKY_HOLDING.base,
    run: (world: MoveWorld, move: MoveRecord) =>
      runRoute(world, move, { assets: 97n, deposit: 90n }),
    lands: SKY_HOLDING.held,
    deposit: 90n,
  },
  out: {
    world: { balances: { [SUSDS_PORTAL]: 100n } },
    send: (world: MoveWorld) => world.service.withdraw(SKY_HOLDING.id, 100n, "op-1"),
    source: SKY_HOLDING.held,
    run: (world: MoveWorld, move: MoveRecord) =>
      runRoute(world, move, { assets: 97n, deposit: 90n }),
    lands: SKY_HOLDING.base,
    deposit: 90n,
  },
  vault: {
    world: { rail: "executor", balances: { [DAI_PORTAL]: VAULT_AMOUNT } },
    send: (world: MoveWorld) => world.service.add(VAULT_HOLDING.id, VAULT_AMOUNT, "op-1"),
    source: VAULT_HOLDING.base,
    run: (world: MoveWorld, move: MoveRecord) =>
      runVaultRoute(world, move, { assets: VAULT_AMOUNT, deposit: 900n }),
    lands: VAULT_HOLDING.held,
    deposit: 900n,
  },
} satisfies Record<string, { world: WorldOptions } & Record<string, unknown>>

/** A move whose burn went out and was left in flight, and the tracker over a node that drops it. */
async function sentMove(kind: keyof typeof MOVES = "in") {
  const world = await moveWorld({ burns: "inFlight", ...MOVES[kind].world })
  await expect(MOVES[kind].send(world)).rejects.toThrow(TxInFlightError)
  const [record] = await world.moves.open()
  if (!record) throw new Error("no move")
  const [burn] = (await world.account.moveBurns(MOVES[kind].source, record.rail)).burns
  let receipt: { status: TxStatus; blockNumber?: number } = { status: TxStatus.DROPPED }
  const node = { getTxReceipt: async () => receipt } as unknown as WithdrawalTrackerNode
  const step = withdrawalStepper(
    world.withdrawals,
    {
      db: world.db,
      node,
      live: memoryStore<ReadonlySet<string>>(new Set()).readonly,
      // The fake L2 token is no field element; only the fake ids read it.
      deployment: { portal: SKY_HOLDING.base.portal as Hex, l2Token: `0x${"0b".repeat(32)}` },
      withdrawalIds: (async () => [
        { withdrawalId: { toString: () => burn?.withdrawalId }, messageHash: Fr.ONE },
      ]) as never,
      finalizationReader: {
        isSpent: async () => false,
        spentMany: async () => [],
        resolveL1TxHash: async () => undefined,
      },
    },
    () => world.clock.now,
  )
  const land = () => void (receipt = { status: TxStatus.CHECKPOINTED, blockNumber: 7 })
  /** What Savings shows of the move now. */
  const shown = async () => {
    const read = await world.read(record.id)
    const withdrawal = await world.withdrawals.get(record.withdrawalLocalId ?? "")
    return { phase: read.phase, state: selectMoveState(read, withdrawal, world.clock.now) }
  }
  return { world, move: record, step, land, shown }
}

describe("a move whose burn a node answered dropped", () => {
  it.each(["in", "out", "vault"] as const)(
    "keeps a move %s moving, and claims it on this device once its burn lands",
    async (kind) => {
      const { world, move, step, land, shown } = await sentMove(kind)
      for (let i = 0; i < 3; i++) {
        await step()
        await world.settle()
        world.clock.now += 60_000
      }
      expect(await shown()).toEqual({ phase: "burning", state: { kind: "submitting" } })

      land()
      await step()
      await world.settle()
      expect((await world.read(move.id)).phase).toBe("burned")
      const { run, lands, deposit } = MOVES[kind]
      await run(world, move)
      await world.settle()
      expect(await world.read(move.id)).toMatchObject({
        phase: "claimed",
        deposit: { amount: deposit },
      })
      expect((await world.moves.view.get()).records).toHaveLength(1)
      expect(await world.account.balance(lands)).toBe(deposit)
    },
  )

  it("is claimed once its burn lands after an older build failed it and a conflict revived it", async () => {
    const { world, move, step, land } = await sentMove()
    await endAsOlderBuild(world, move, "failed")
    // A later burn of the same notes is refused for this one, which a node still holds.
    const localId = move.withdrawalLocalId ?? ""
    const { l2TxHash } = (await world.withdrawals.get(localId)) ?? {}
    const revived = await revivePendingWithdrawal(world.withdrawals, l2TxHash ?? "")
    expect(revived).toMatchObject({ phase: "submitting" })

    land()
    await step()
    const [burn] = (await world.account.moveBurns(SKY_HOLDING.base, "skyEscrow")).burns
    const mined = { blockNumber: 7, messages: [{ withdrawalId: burn?.withdrawalId }] }
    expect(await world.withdrawals.get(localId)).toMatchObject(mined)
    expect(await world.replay()).toMatchObject({ written: 1 })
    await runRoute(world, move, { assets: 97n, deposit: 90n })
    await world.settle()
    expect((await world.moves.view.get()).records).toEqual([
      expect.objectContaining({
        id: move.id,
        phase: "claimed",
        deposit: expect.objectContaining({ amount: 90n }),
      }),
    ])
    expect(await world.account.balance(SKY_HOLDING.held)).toBe(90n)
  })

  it("ends failed once its burn can no longer land", async () => {
    const { world, step, shown } = await sentMove()
    world.clock.now += IN_FLIGHT_LIFE_MS + CLOCK_SKEW_MARGIN_MS
    await step()
    await world.settle()
    expect(await shown()).toEqual({ phase: "burning", state: { kind: "submitting" } })

    world.clock.now += 1
    await step()
    await world.settle()
    expect(await shown()).toMatchObject({ phase: "failed", state: { kind: "failed" } })
    expect(await world.moves.open()).toEqual([])
  })
})
