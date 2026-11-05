/**
 * Every holding the sandbox profile lists as ready, moved in and back through the running relayer
 * by front-core's Moves service. Needs `pnpm sandbox:up`; run with `pnpm test:holdings`.
 */
import { afterAll, describe, expect, it } from "vitest"
import { waitForMoveState } from "@obsidion/front-core/moves"
import { parseUnits } from "viem"
import { createAccount } from "../../scripts/holdings/account.js"
import { fundAccount, openMovesSession } from "../../scripts/holdings/session.js"

const MOVE_MS = 900_000
const AMOUNT = parseUnits("20", 18)

const alias = `e2e-${Date.now()}`
await createAccount(alias, false)
const opened = await openMovesSession(alias)
const { moves } = opened
const ready = moves.list().filter((p) => p.availability === "ready")
await fundAccount(opened, AMOUNT * BigInt(ready.length))

afterAll(() => opened.close())

describe.each(ready.map((p) => [p.featureId] as const))("%s", (featureId) => {
  it(
    "moves the base's token in and every held token back",
    async () => {
      const added = await moves.add(featureId, AMOUNT)
      await waitForMoveState(moves, added.id, "done", { ms: MOVE_MS })
      const { amount: shares } = await moves.balance(featureId)
      expect(shares).toBeGreaterThanOrEqual(added.quote!.minOut)

      const withdrawn = await moves.withdraw(featureId, shares)
      await waitForMoveState(moves, withdrawn.id, "done", { ms: MOVE_MS })
      const after = await moves.balance(featureId)
      expect(after.amount).toBe(0n)
    },
    2 * MOVE_MS,
  )
})
