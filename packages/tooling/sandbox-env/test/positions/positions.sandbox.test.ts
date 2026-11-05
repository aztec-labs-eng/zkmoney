/**
 * Every position the sandbox profile lists as ready, moved in and back through the running relayer
 * by front-core's Positions service. Needs `pnpm sandbox:up`; run with `pnpm test:positions`.
 */
import { afterAll, describe, expect, it } from "vitest"
import { waitForMoveState } from "@obsidion/front-core/positions"
import { parseUnits } from "viem"
import { createAccount } from "../../scripts/positions/account.js"
import { fundAccount, openPositionsSession } from "../../scripts/positions/session.js"

const MOVE_MS = 900_000
const AMOUNT = parseUnits("20", 18)

const alias = `e2e-${Date.now()}`
await createAccount(alias, false)
const opened = await openPositionsSession(alias)
const { positions } = opened
const ready = positions.list().filter((p) => p.availability === "ready")
await fundAccount(opened, AMOUNT * BigInt(ready.length))

afterAll(() => opened.close())

describe.each(ready.map((p) => [p.featureId] as const))("%s", (featureId) => {
  it(
    "moves Main's token in and every share back",
    async () => {
      const added = await positions.add(featureId, AMOUNT)
      await waitForMoveState(positions, added.id, "done", { ms: MOVE_MS })
      const { amount: shares } = await positions.balance(featureId)
      expect(shares).toBeGreaterThanOrEqual(added.quote!.minOut)

      const withdrawn = await positions.withdraw(featureId, shares)
      await waitForMoveState(positions, withdrawn.id, "done", { ms: MOVE_MS })
      const after = await positions.balance(featureId)
      expect(after.amount).toBe(0n)
    },
    2 * MOVE_MS,
  )
})
