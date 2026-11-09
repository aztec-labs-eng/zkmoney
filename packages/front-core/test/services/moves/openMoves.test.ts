// @vitest-environment node
import { describe, expect, it } from "vitest"
import type { Address } from "viem"
import { SKY_HOLDING } from "./fixtures"
import { moveWorld, runRoute } from "./moveWorld"

const SKY = SKY_HOLDING.id
const TO = `0x${"0d".repeat(20)}` as Address

describe("openMoves", () => {
  it("lists only holdings whose rail has a port, and refuses a holding it does not serve", async () => {
    const world = await moveWorld()
    expect(world.service.list()).toEqual([SKY_HOLDING])
    const executor = { ...SKY_HOLDING, id: "fea-executor", rail: "executor" as const }
    world.ports.holdings = [SKY_HOLDING, executor]
    expect(world.service.list()).toEqual([SKY_HOLDING])
    await expect(world.service.quote("fea-executor", "in", 100n)).rejects.toMatchObject({
      code: "holding.noRoute",
    })
    await expect(world.service.add("fea-none", 100n, "op-1")).rejects.toMatchObject({
      code: "holding.noRoute",
    })
  })

  it("reads both balances and what the held balance redeems for", async () => {
    const world = await moveWorld()
    world.l1.sharePrice = 2n * 10n ** 18n
    const move = await world.service.add(SKY, 100n, "op-1")
    await runRoute(world, move, { assets: 97n, deposit: 40n })
    await world.settle()
    expect(await world.service.balance(SKY)).toEqual({ held: 40n, value: 80n, base: 900n })
  })

  it("recovers a move before its route runs, and refuses once it has", async () => {
    const world = await moveWorld()
    const move = await world.service.add(SKY, 100n, "op-1")
    expect(world.service.recoverable(move)).toBe(true)
    const txHash = await world.service.recover(move.id, TO)
    expect(await world.read(move.id)).toMatchObject({
      phase: "recovered",
      recoveredTo: TO,
      l1: { recoveryTx: txHash },
    })
    // The settle pass reads the same recovery from L1 and leaves the move as it is.
    await world.l1.release(SKY_HOLDING.base.portal as Address, (await world.withdrawalId(move))!)
    await world.settle()
    expect((await world.read(move.id)).l1?.recoveryTx).toBe(txHash)

    const ran = await world.service.add(SKY, 100n, "op-2")
    await runRoute(world, ran, { assets: 97n, deposit: 90n })
    await world.settle()
    const claimed = await world.read(ran.id)
    expect(world.service.recoverable(claimed)).toBe(false)
    await expect(world.service.recover(ran.id, TO)).rejects.toMatchObject({
      code: "move.noRecovery",
    })
  })
})
