// @vitest-environment node
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { Hex } from "viem"
import { describe, expect, it } from "vitest"
import { executorRoutes } from "../../../src/core/services/moves/executorRoutes"
import type { MoveDirection } from "../../../src/engine/moveTransition"
import { DAI, FEED, fakeL1, LIMITS, RECOVERY_KEYS, VAULT_HOLDING } from "./fixtures"
import type { FakeL1 } from "./fixtures"
import { moveRoutesContract, NONCE } from "./moveRoutesContract"

const AMOUNT = 1_000n * 10n ** 18n
const OTHER_COMMITMENT = `0x00${"6d".repeat(31)}` as Hex

const routesOver = (l1: FakeL1) => executorRoutes({ l1: l1.client, eth: { feed: FEED } })

describe("executorRoutes", () => {
  moveRoutesContract({
    l1: () => fakeL1(),
    routes: routesOver,
    holding: VAULT_HOLDING,
    amount: AMOUNT,
    token: { address: DAI, symbol: "DAI", decimals: 18 },
    limits: LIMITS,
    keys: RECOVERY_KEYS,
    escrowTip: () => undefined,
    recoveredToken: () => {
      throw new Error("the executor rail recovers no escrow")
    },
  })

  /** A move of `direction` built on a fresh fake, and its record's fields `outcome` reads. */
  const moveOn = async (direction: MoveDirection) => {
    const l1 = fakeL1()
    const routes = routesOver(l1)
    const route = await routes.read(VAULT_HOLDING)
    const from = AztecAddress.fromBigIntUnsafe(1n)
    const recipientCommitment = await routes.commitment(new Fr(1n), from)
    const quote = await routes.quote(route, direction, AMOUNT)
    const args = { direction, amount: AMOUNT, from, nonce: NONCE, recipientCommitment }
    const built = routes.build(route, { ...args, recovery: RECOVERY_KEYS }, quote)
    return { l1, routes, route, move: { ...built, direction, recipientCommitment } }
  }

  it.each(["in", "out"] as const)(
    "reads a move %s's run from the vault's last event before its deposit, in that tx only",
    async (direction) => {
      const { l1, routes, route, move } = await moveOn(direction)
      const other = await l1.executorRun(direction, OTHER_COMMITMENT, {
        assets: [3n],
        deposited: 3n,
      })
      const atOther = { from: other.blockNumber, to: other.blockNumber }
      expect(await routes.outcome(route, move, atOther)).toBeUndefined()
      const ran = await l1.executorRun(direction, move.recipientCommitment, {
        assets: [5n, 7n],
        deposited: 9n,
        trailing: [11n],
      })
      const at = { from: ran.blockNumber, to: ran.blockNumber }
      expect(await routes.outcome(route, move, at)).toEqual({ kind: "ran", assets: 7n })
      const before = { from: 0n, to: ran.blockNumber - 1n }
      expect(await routes.outcome(route, move, before)).toBeUndefined()
    },
  )

  it("refuses as unread a deposit to the move's commitment that no vault event precedes", async () => {
    const { l1, routes, route, move } = await moveOn("in")
    const made = await l1.deposit(move.destination, move.recipientCommitment, 9n)
    const at = { from: made.blockNumber, to: made.blockNumber }
    await expect(routes.outcome(route, move, at)).rejects.toMatchObject({
      code: "move.routeUnread",
    })
  })
})
