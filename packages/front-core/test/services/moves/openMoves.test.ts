// @vitest-environment node
import { createPace } from "@obsidion/core/cadence"
import { describe, expect, it } from "vitest"
import type { Address } from "viem"
import { moveQuotes } from "../../../src/core/services/moves/moveQuotes"
import {
  recoverableRails,
  runnableRails,
  selectMoveRecoverable,
} from "../../../src/core/services/moves/openMoves"
import { queries } from "../../../src/engine/query"
import { fixed } from "../../../src/engine/service"
import { memoryStore } from "../../../src/engine/store"
import { SKY_HOLDING } from "./fixtures"
import { moveWorld, runRoute, type MoveWorld } from "./moveWorld"

const SKY = SKY_HOLDING.id
const TO = `0x${"0d".repeat(20)}` as Address

const quotesOf = (world: MoveWorld) =>
  moveQuotes(
    queries({
      pace: createPace(),
      visible: memoryStore(true).readonly,
      now: () => world.clock.now,
    }),
    fixed("ports", world.ports),
  )

describe("openMoves", () => {
  it("refuses a holding no rail serves", async () => {
    const world = await moveWorld()
    await expect(quotesOf(world)("fea-none", "in", 100n).read()).rejects.toMatchObject({
      code: "holding.noRoute",
    })
    await expect(world.service.add("fea-none", 100n, "op-1")).rejects.toMatchObject({
      code: "holding.noRoute",
    })
  })

  it("refuses a move that would land less than its review showed, before sending", async () => {
    let drop = 0n
    const world = await moveWorld({
      routes: (routes) => ({
        ...routes,
        quote: async (route, direction, amount) => {
          const quote = await routes.quote(route, direction, amount)
          return { ...quote, conversionOut: quote.conversionOut - drop }
        },
      }),
    })
    const reviewed = await quotesOf(world)(SKY, "in", 100n).read()
    drop = 1n
    await expect(world.service.add(SKY, 100n, "op-1", reviewed)).rejects.toMatchObject({
      code: "move.quoteChanged",
    })
    expect((await world.moves.view.get()).records).toEqual([])
    expect(await world.account.balance(SKY_HOLDING.base)).toBe(1_000n)
  })

  it("recovers a move before its route runs, and refuses once it has", async () => {
    const world = await moveWorld()
    const rails = recoverableRails(world.ports)
    const move = await world.service.add(SKY, 100n, "op-1")
    expect(selectMoveRecoverable(move, rails)).toBe(true)
    // Before its release funds the escrow there is nothing to recover.
    await expect(world.service.recover(move.id, TO)).rejects.toMatchObject({
      code: "move.escrowEmpty",
    })
    await world.l1.release(SKY_HOLDING.base.portal as Address, (await world.withdrawalId(move))!)
    await world.l1.fund(world.l1.escrowFor(move.nonce), 97n)
    const txHash = await world.service.recover(move.id, TO)
    expect(await world.read(move.id)).toMatchObject({
      phase: "recovered",
      recoveredTo: TO,
      l1: { recoveryTx: txHash },
    })
    // The settle pass reads the same recovery from L1 and leaves the move as it is.
    await world.settle()
    expect((await world.read(move.id)).l1?.recoveryTx).toBe(txHash)

    const ran = await world.service.add(SKY, 100n, "op-2")
    await runRoute(world, ran, { assets: 97n, deposit: 90n })
    await world.settle()
    const claimed = await world.read(ran.id)
    expect(selectMoveRecoverable(claimed, rails)).toBe(false)
    await expect(world.service.recover(ran.id, TO)).rejects.toMatchObject({
      code: "move.noRecovery",
    })
  })
  it("runs a stalled move's escrow with the account's keys, and refuses once it ran", async () => {
    const world = await moveWorld()
    expect(runnableRails(world.ports)).toEqual(new Set(["skyEscrow"]))
    const move = await world.service.add(SKY, 100n, "op-1")
    if (move.rail !== "skyEscrow") throw new Error("the move is not on the escrow rail")
    await world.l1.release(SKY_HOLDING.base.portal as Address, (await world.withdrawalId(move))!)
    await world.l1.fund(move.escrow.address, 97n)
    await world.service.run(move.id)
    expect(world.l1.fundsOf(move.escrow.address)).toBe(0n)
    await world.settle()
    expect((await world.read(move.id)).phase).toBe("released")
    await expect(world.service.run(move.id)).rejects.toMatchObject({ code: "move.escrowRan" })
  })
})
