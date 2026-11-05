/**
 * A withdrawal from the sandbox's mock vault whose liquidity goes between the quote and the burn:
 * the route reverts, the burn stays pending in the portal, and `recover` names what it needs.
 * Needs `pnpm sandbox:up`.
 */
import { execFileSync } from "node:child_process"
import { afterAll, expect, it } from "vitest"
import { selectMoveState } from "@obsidion/front-core/moves"
import { parseUnits } from "viem"
import { readSandboxHoldings } from "../../scripts/lib/sandboxHoldings.js"
import {
  createAccount,
  readStoredAccount,
  recoveryAddress,
} from "../../scripts/holdings/account.js"
import { fundAccount, openMovesSession } from "../../scripts/holdings/session.js"
import { holdingFeatureIdOf } from "../../scripts/holdings/holdingRows.js"

const MOVE_MS = 900_000
const mock = readSandboxHoldings().find((h) => h.kind === "yield" && "mock" in h.share)!
const liquidity = (amount: string) =>
  execFileSync("pnpm", ["sandbox:vault", "--vault", mock.tag, "liquidity", amount], {
    cwd: new URL("../..", import.meta.url),
  })

const alias = `e2e-recover-${Date.now()}`
await createAccount(alias, false)
let drainOnBurn = false
const opened = await openMovesSession(alias, (account) => ({
  ...account,
  burn(burn, onTxHash) {
    if (drainOnBurn) liquidity("0")
    return account.burn(burn, onTxHash)
  },
}))
const { moves } = opened
const featureId = holdingFeatureIdOf(opened.deployment, mock)

afterAll(async () => {
  liquidity("max")
  await opened.close()
})

it(
  "leaves an illiquid exit pending in the portal, and refuses its recovery for want of a client",
  async () => {
    await fundAccount(opened, parseUnits("20", 18))
    const added = await moves.add(featureId, parseUnits("20", 18))
    await waitDone(added.id)
    const { amount: shares } = await moves.balance(featureId)

    drainOnBurn = true
    const exit = await moves.withdraw(featureId, shares)
    await expect
      .poll(() => stateOf(exit.id), { timeout: MOVE_MS, interval: 10_000 })
      .toMatchObject({ kind: "delayed", reason: "illiquidVault" })

    const to = recoveryAddress(readStoredAccount(alias))
    await expect(moves.recover(featureId, exit.id, to)).rejects.toMatchObject({
      code: "move.recoveryUnavailable",
    })
  },
  3 * MOVE_MS,
)

function stateOf(id: string) {
  const move = moves.records.get().records.find((m) => m.id === id)
  const withdrawal = moves.withdrawals.get().records.find((w) => w.localId === id)
  return move && withdrawal ? selectMoveState(move, withdrawal, Date.now()) : undefined
}

async function waitDone(id: string) {
  await expect.poll(() => stateOf(id)?.kind, { timeout: MOVE_MS, interval: 10_000 }).toBe("done")
}
