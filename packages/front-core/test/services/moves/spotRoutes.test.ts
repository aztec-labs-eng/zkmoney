// @vitest-environment node
import type { Address, Hex } from "viem"
import { describe, expect, it } from "vitest"
import type { MoveDirection, MoveQuote } from "../../../src/engine/moves/moveTransition"
import { feedOf } from "../../engine/feedFixtures"
import { DAI_PORTAL, VAULT_B_HOLDING, VAULT_B_PORTAL, VAULT_PORTAL, fakeL1 } from "./fixtures"
import { moveWorld } from "./moveWorld"
import { SPOT_HOLDING, spotRoutesOver } from "./spotFixtures"

const ETH = SPOT_HOLDING.id
const VAULT = VAULT_B_HOLDING.id
const AMOUNT = 1_000n * 10n ** 18n
const WITHDRAWAL = `0x${"5a".repeat(32)}` as Hex
const TO = `0x${"0d".repeat(20)}` as Address

/** A world with a vault and a spot asset, both on the DAI bridge, each on its own executor rail. */
const tradingWorld = (opts: Parameters<typeof moveWorld>[0] = {}) =>
  moveWorld({
    rail: "executor",
    vaults: [VAULT_B_HOLDING],
    spot: true,
    balances: { [DAI_PORTAL]: 4n * AMOUNT, [VAULT_PORTAL]: AMOUNT, [VAULT_B_PORTAL]: AMOUNT },
    ...opts,
  })

describe("spotRoutes", () => {
  it.each(["in", "out"] as const)(
    "reads a trade %s's run from the deposit its release made, with no vault event",
    async (direction: MoveDirection) => {
      const world = await tradingWorld()
      const move =
        direction === "in"
          ? await world.service.add(ETH, AMOUNT, "op-1")
          : await world.service.withdraw(ETH, AMOUNT, "op-1")
      const source = direction === "in" ? DAI_PORTAL : VAULT_PORTAL
      const withdrawalId = (await world.withdrawalId(move)) ?? WITHDRAWAL
      const ran = await world.l1.executorRun(direction, move.recipientCommitment, {
        assets: [],
        deposited: 9n,
        release: { portal: source, withdrawalId },
      })

      await world.settle()
      expect(await world.read(move.id)).toMatchObject({
        holdingId: ETH,
        phase: "claimed",
        assets: 9n,
        deposit: { amount: 9n },
        l1: { releaseTx: ran.txHash, depositTx: ran.txHash },
      })
    },
  )

  it("builds a burn with the floor the person reviewed while the swap still clears it", async () => {
    const routes = spotRoutesOver(fakeL1())
    const quote = await routes.quote(await routes.read(SPOT_HOLDING), "in", AMOUNT)
    const reviewed: MoveQuote = { ...quote, conversionOut: 100n, conversionMinOut: 99n }

    expect(routes.requote?.(reviewed, { ...quote, conversionOut: 99n })).toMatchObject({
      conversionOut: 99n,
      conversionMinOut: 99n,
      relayerTip: quote.relayerTip,
    })
    expect(routes.requote?.(reviewed, { ...quote, conversionOut: 98n })).toBeUndefined()
  })

  it("refuses a trade whose swap fell under the reviewed floor, before sending", async () => {
    const world = await tradingWorld()
    const routes = spotRoutesOver(world.l1)
    const quote = await routes.quote(await routes.read(SPOT_HOLDING), "in", AMOUNT)
    const reviewed = { ...quote, conversionMinOut: quote.conversionOut + 1n }

    await expect(world.service.add(ETH, AMOUNT, "op-1", reviewed)).rejects.toMatchObject({
      code: "move.quoteChanged",
    })
    expect((await world.moves.view.get()).records).toEqual([])
  })

  // A sale deposits into the DAI portal, as a move out of any vault on DAI does, and a buy burns
  // from the DAI bridge, as a move into one does.
  it("replays each burn as its own rail's move: a trade is no vault's, and a vault's no trade", async () => {
    const first = await tradingWorld()
    const made = {
      buy: await first.service.add(ETH, AMOUNT, "op-1"),
      sale: await first.service.withdraw(ETH, AMOUNT, "op-2"),
      saved: await first.service.add(VAULT, AMOUNT, "op-3"),
      unsaved: await first.service.withdraw(VAULT, AMOUNT, "op-4"),
    }
    const fresh = await tradingWorld({ l1: first.l1, account: first.account })

    expect((await fresh.replay()).written).toBe(4)
    const replayed = (await fresh.moves.view.get()).records
    const owner = (nonce: Hex) => {
      const move = replayed.find((r) => r.nonce === nonce)
      return move && [move.holdingId, move.direction]
    }
    expect({
      buy: owner(made.buy.nonce),
      sale: owner(made.sale.nonce),
      saved: owner(made.saved.nonce),
      unsaved: owner(made.unsaved.nonce),
    }).toEqual({
      buy: [ETH, "in"],
      sale: [ETH, "out"],
      saved: [VAULT, "in"],
      unsaved: [VAULT, "out"],
    })
    expect((await fresh.replay()).written).toBe(0)
  })

  it("shows a trade in Activity as a trade, and never among the Savings moves", async () => {
    const world = await tradingWorld()
    const buy = await world.service.add(ETH, AMOUNT, "op-1")
    const saved = await world.service.add(VAULT, AMOUNT, "op-2")
    const feed = feedOf(
      { moves: [...(await world.moves.view.get()).records] },
      { investIds: new Set([ETH]) },
    )
    const moves = feed.items.flatMap((item) => (item.kind === "move" ? [item] : []))

    expect(feed.savings.items.map((item) => item.move.id)).toEqual([saved.id])
    expect(feed.savingsCsv.moves.map((move) => move.id)).toEqual([saved.id])
    expect(moves.map((item) => [item.move.id, item.trade ?? false]).sort()).toEqual(
      [
        [buy.id, true],
        [saved.id, false],
      ].sort(),
    )
  })

  it("recovers a trade whose route never ran through the rail that serves it", async () => {
    const world = await tradingWorld()
    const move = await world.service.add(ETH, AMOUNT, "op-1")
    world.clock.now += 15 * 24 * 60 * 60 * 1000

    const txHash = await world.service.recover(move.id, TO)
    expect(await world.read(move.id)).toMatchObject({
      phase: "recovered",
      recoveredTo: TO,
      l1: { recoveryTx: txHash },
    })
  })
})
