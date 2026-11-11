// @vitest-environment node
import { createPace } from "@obsidion/core/cadence"
import { describe, expect, it } from "vitest"
import { holdingLimits } from "../../../src/core/services/moves/holdingLimits"
import { moveQuotes } from "../../../src/core/services/moves/moveQuotes"
import { moveLimit } from "../../../src/engine/moveState"
import type { MoveDirection } from "../../../src/engine/moveTransition"
import { queries } from "../../../src/engine/query"
import { fixed } from "../../../src/engine/service"
import { memoryStore } from "../../../src/engine/store"
import { VAULT_HOLDING } from "./fixtures"
import { moveWorld, type MoveWorld } from "./moveWorld"

const AMOUNT = 1_000n * 10n ** 18n
const VAULT = VAULT_HOLDING.id

/** The limit a quoted move of `AMOUNT` meets, both read as the sheet reads them. */
async function refusal(world: MoveWorld, holdingId: string, direction: MoveDirection) {
  const query = queries({
    pace: createPace(),
    visible: memoryStore(true).readonly,
    now: () => world.clock.now,
  })
  const ports = fixed("ports", world.ports)
  const [limits, quote] = await Promise.all([
    holdingLimits(query, ports)(holdingId).read(),
    moveQuotes(query, ports)(holdingId, direction, AMOUNT).read(),
  ])
  return { quote, limit: moveLimit({ direction, amount: AMOUNT, quote }, limits) }
}

describe("holdingLimits", () => {
  it("refuses a move in to a vault at its cap, and lets funds leave it", async () => {
    const world = await moveWorld({ rail: "executor" })
    world.l1.limits.maxDeposit = 0n
    expect((await refusal(world, VAULT, "in")).limit).toBe("vaultFull")
    expect((await refusal(world, VAULT, "out")).limit).toBeUndefined()
  })

  it("takes a move in that fills the room left, and refuses one base unit more", async () => {
    const world = await moveWorld({ rail: "executor" })
    const { quote } = await refusal(world, VAULT, "in")
    world.l1.limits.maxDeposit = quote.conversionOut
    expect((await refusal(world, VAULT, "in")).limit).toBeUndefined()
    world.l1.limits.maxDeposit = quote.conversionOut - 1n
    expect((await refusal(world, VAULT, "in")).limit).toBe("vaultFull")
  })

  it("refuses a move out of a vault with less free than the shares it redeems", async () => {
    const world = await moveWorld({ rail: "executor" })
    const { quote } = await refusal(world, VAULT, "out")
    world.l1.limits.maxRedeem = quote.routed - 1n
    expect((await refusal(world, VAULT, "out")).limit).toBe("illiquidVault")
    expect((await refusal(world, VAULT, "in")).limit).toBeUndefined()
    world.l1.limits.maxRedeem = quote.routed
    expect((await refusal(world, VAULT, "out")).limit).toBeUndefined()
  })

  it("fails for a holding no rail serves", async () => {
    const world = await moveWorld()
    const query = queries({ pace: createPace(), visible: memoryStore(true).readonly, now: () => 0 })
    await expect(
      holdingLimits(query, fixed("ports", world.ports))("fea-none").read(),
    ).rejects.toMatchObject({ code: "holding.noRoute" })
  })
})
