/**
 * A second device holds no record of the account's moves. Its `positionsReplay` rebuilds them from
 * the burns' recovery events and claims their deposits, so it reads the balances the first device
 * reads. Needs `pnpm sandbox:up`; run with `pnpm test:positions`.
 */
import { describe, expect, it, vi } from "vitest"
import { waitForMoveState } from "@obsidion/front-core/positions"
import { parseUnits } from "viem"
import { createAccount } from "../../scripts/positions/account.js"
import { fundAccount, openPositionsSession } from "../../scripts/positions/session.js"

const MOVE_MS = 900_000
const REPLAY_MS = 600_000
const AMOUNT = parseUnits("20", 18)

const alias = `replay-${Date.now()}`
await createAccount(alias, false)

describe("a fresh device", () => {
  it(
    "replays the account's moves and reports the full Main balance",
    async () => {
      const first = await openPositionsSession(alias)
      const { positions } = first
      const featureId = positions.list().find((p) => p.availability === "ready")?.featureId
      if (!featureId) throw new Error("the sandbox profile lists no ready position")
      let held: { main: bigint; amount: bigint }
      try {
        // The funding claim leaves a note only its own claim finds; moving it all spends it.
        await fundAccount(first, AMOUNT)
        const added = await positions.add(featureId, AMOUNT)
        await waitForMoveState(positions, added.id, "done", { ms: MOVE_MS })
        const { amount } = await positions.balance(featureId)
        const withdrawn = await positions.withdraw(featureId, amount / 2n)
        await waitForMoveState(positions, withdrawn.id, "done", { ms: MOVE_MS })
        held = await positions.balance(featureId)
        expect(held.main).toBeGreaterThan(0n)
      } finally {
        await first.close()
      }

      const fresh = await openPositionsSession(alias, undefined, `fresh-${Date.now()}`)
      try {
        await vi.waitFor(
          async () => {
            const read = await fresh.positions.balance(featureId)
            expect({ main: read.main, amount: read.amount }).toEqual({
              main: held.main,
              amount: held.amount,
            })
            const replayed = fresh.positions.moves.get().records
            expect(
              replayed.map((m) => [m.direction, m.phase, m.replayedFrom !== undefined]),
            ).toEqual([
              ["out", "claimed", true],
              ["in", "claimed", true],
            ])
          },
          { timeout: REPLAY_MS, interval: 5_000 },
        )
      } finally {
        await fresh.close()
      }
    },
    2 * MOVE_MS + REPLAY_MS,
  )
})
