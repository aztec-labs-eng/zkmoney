/**
 * A second device holds no record of the account's moves. Its `movesReplay` rebuilds them from
 * the burns' recovery events and claims their deposits, so it reads the balances the first device
 * reads. Needs `pnpm sandbox:up`; run with `pnpm test:holdings`.
 */
import { describe, expect, it, vi } from "vitest"
import { waitForMoveState } from "@obsidion/front-core/moves"
import { parseUnits } from "viem"
import { createAccount } from "../../scripts/holdings/account.js"
import { fundAccount, openMovesSession } from "../../scripts/holdings/session.js"

const MOVE_MS = 900_000
const REPLAY_MS = 600_000
const AMOUNT = parseUnits("20", 18)

const alias = `replay-${Date.now()}`
await createAccount(alias, false)

describe("a fresh device", () => {
  it(
    "replays the account's moves and reports the full base balance",
    async () => {
      const first = await openMovesSession(alias)
      const { moves } = first
      const featureId = moves.list().find((p) => p.availability === "ready")?.featureId
      if (!featureId) throw new Error("the sandbox profile lists no ready holding")
      let held: { base: bigint; amount: bigint }
      try {
        // The funding claim leaves a note only its own claim finds; moving it all spends it.
        await fundAccount(first, AMOUNT)
        const added = await moves.add(featureId, AMOUNT)
        await waitForMoveState(moves, added.id, "done", { ms: MOVE_MS })
        const { amount } = await moves.balance(featureId)
        const withdrawn = await moves.withdraw(featureId, amount / 2n)
        await waitForMoveState(moves, withdrawn.id, "done", { ms: MOVE_MS })
        held = await moves.balance(featureId)
        expect(held.base).toBeGreaterThan(0n)
      } finally {
        await first.close()
      }

      const fresh = await openMovesSession(alias, undefined, `fresh-${Date.now()}`)
      try {
        await vi.waitFor(
          async () => {
            const read = await fresh.moves.balance(featureId)
            expect({ base: read.base, amount: read.amount }).toEqual({
              base: held.base,
              amount: held.amount,
            })
            const replayed = fresh.moves.records.get().records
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
