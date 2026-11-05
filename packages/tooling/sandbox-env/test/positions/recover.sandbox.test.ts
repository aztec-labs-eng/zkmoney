/**
 * A withdrawal from the sandbox's mock vault whose liquidity goes between the quote and the burn:
 * the route reverts, the burn stays pending in the portal, and `recover` names what it needs.
 * Needs `pnpm sandbox:up`.
 */
import { execFileSync } from "node:child_process"
import { afterAll, expect, it } from "vitest"
import { selectPositionMoveState } from "@obsidion/front-core/positions"
import { parseUnits } from "viem"
import { readSandboxVaults } from "../../scripts/lib/sandboxVaults.js"
import {
  createAccount,
  readStoredAccount,
  recoveryAddress,
} from "../../scripts/positions/account.js"
import { fundAccount, openPositionsSession } from "../../scripts/positions/session.js"
import { vaultFeatureId } from "../../scripts/positions/vaultRows.js"

const MOVE_MS = 900_000
const mock = readSandboxVaults().find((v) => "mock" in v.share)!
const liquidity = (amount: string) =>
  execFileSync("pnpm", ["sandbox:vault", "--vault", mock.tag, "liquidity", amount], {
    cwd: new URL("../..", import.meta.url),
  })

const alias = `e2e-recover-${Date.now()}`
await createAccount(alias, false)
let drainOnBurn = false
const opened = await openPositionsSession(alias, (account) => ({
  ...account,
  burn(burn, onTxHash) {
    if (drainOnBurn) liquidity("0")
    return account.burn(burn, onTxHash)
  },
}))
const { positions } = opened
const featureId = vaultFeatureId(opened.deployment, mock.tag)

afterAll(async () => {
  liquidity("max")
  await opened.close()
})

it(
  "leaves an illiquid exit pending in the portal, and refuses its recovery for want of a client",
  async () => {
    await fundAccount(opened, parseUnits("20", 18))
    const added = await positions.add(featureId, parseUnits("20", 18))
    await waitDone(added.id)
    const { amount: shares } = await positions.balance(featureId)

    drainOnBurn = true
    const exit = await positions.withdraw(featureId, shares)
    await expect
      .poll(() => stateOf(exit.id), { timeout: MOVE_MS, interval: 10_000 })
      .toMatchObject({ kind: "delayed", reason: "illiquidVault" })

    const to = recoveryAddress(readStoredAccount(alias))
    await expect(positions.recover(featureId, exit.id, to)).rejects.toMatchObject({
      code: "position.recoveryUnavailable",
    })
  },
  3 * MOVE_MS,
)

function stateOf(id: string) {
  const move = positions.moves.get().records.find((m) => m.id === id)
  const withdrawal = positions.withdrawals.get().records.find((w) => w.localId === id)
  return move && withdrawal ? selectPositionMoveState(move, withdrawal, Date.now()) : undefined
}

async function waitDone(id: string) {
  await expect.poll(() => stateOf(id)?.kind, { timeout: MOVE_MS, interval: 10_000 }).toBe("done")
}
