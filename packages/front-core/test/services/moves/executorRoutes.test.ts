// @vitest-environment node
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { decodeMultiStepPayload } from "@obsidion/l1-contracts/multi_step/index.js"
import type { VaultMoveBurn } from "@obsidion/sdk"
import { getAddress, type Hex } from "viem"
import { describe, expect, it } from "vitest"
import { executorMoveBurns, executorRoutes } from "../../../src/core/services/moves/executorRoutes"
import type { MoveBurn } from "../../../src/core/services/moves/types"
import type { MoveDirection } from "../../../src/engine/moves/moveTransition"
import {
  DAI,
  fakeL1,
  FEE_JAR,
  RECOVERY_KEYS,
  releaseArgsOf,
  SKY_HOLDING,
  VAULT,
  VAULT_HOLDING,
} from "./fixtures"
import type { FakeL1 } from "./fixtures"
import { moveRoutesContract, NONCE, sides } from "./moveRoutesContract"

const AMOUNT = 1_000n * 10n ** 18n
const OTHER_COMMITMENT = `0x00${"6d".repeat(31)}` as Hex
const WITHDRAWAL = `0x${"5a".repeat(32)}` as Hex
const OTHER_WITHDRAWAL = `0x${"6b".repeat(32)}` as Hex
const RECIPIENT = getAddress(`0x${"0d".repeat(20)}`)

const routesOver = (l1: FakeL1) => executorRoutes({ l1: l1.client })

describe("executorRoutes", () => {
  moveRoutesContract({
    l1: () => fakeL1(),
    routes: routesOver,
    holding: VAULT_HOLDING,
    amount: AMOUNT,
    token: { address: DAI, symbol: "DAI", decimals: 18 },
    keys: RECOVERY_KEYS,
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
    const move = { ...built, direction, recipientCommitment, withdrawalId: WITHDRAWAL }
    const { source, destination } = sides(route, direction)
    /** `move` once `withdrawalId`'s release, found in `tx`'s block, is its release. */
    const releasedIn = async (tx: { blockNumber: bigint }, withdrawalId = WITHDRAWAL) => {
      const at = { from: tx.blockNumber, to: tx.blockNumber }
      const release = await routes.release(route, direction, withdrawalId, at)
      if (!release) throw new Error(`no release of ${withdrawalId} in block ${tx.blockNumber}`)
      return { ...move, release }
    }
    const record = {
      ...move,
      id: "move-1",
      holdingId: VAULT_HOLDING.id,
      amount: AMOUNT,
      nonce: NONCE,
      scanFrom: 0n,
      phase: "burned" as const,
      startTime: 0,
    }
    /**
     * The call that recovers `withdrawalId` to `RECIPIENT`, as `move`'s recovery account signs it.
     */
    const recover = (withdrawalId = WITHDRAWAL) =>
      routes.recover(route, record, RECOVERY_KEYS, RECIPIENT, async (executor, tipRecipient) =>
        releaseArgsOf({ executor, amount: AMOUNT, withdrawalId, tipRecipient }),
      )
    return {
      l1,
      routes,
      route,
      move,
      source: source.portal,
      destination: destination.portal,
      releasedIn,
      recover,
    }
  }

  // The portal logs the release after the executor ran the route, so the route's logs come first.
  it.each(["in", "out"] as const)(
    "reads a move %s's run from its release's tx: the vault's last event before its deposit there",
    async (direction) => {
      const { l1, routes, route, move, source, releasedIn } = await moveOn(direction)
      const other = await l1.executorRun(direction, OTHER_COMMITMENT, {
        assets: [3n],
        deposited: 3n,
        release: { portal: source, withdrawalId: OTHER_WITHDRAWAL },
      })
      const atOther = { from: other.blockNumber, to: other.blockNumber }
      const otherReleased = await releasedIn(other, OTHER_WITHDRAWAL)
      expect(await routes.outcome(route, { ...move, ...otherReleased }, atOther)).toBeUndefined()
      const ran = await l1.executorRun(direction, move.recipientCommitment, {
        assets: [5n, 7n],
        deposited: 9n,
        trailing: [11n],
        release: { portal: source, withdrawalId: WITHDRAWAL },
      })
      const at = { from: ran.blockNumber, to: ran.blockNumber }
      expect(await routes.outcome(route, await releasedIn(ran), at)).toEqual({
        kind: "ran",
        assets: 7n,
        deposit: { deposit: ran.deposit, txHash: ran.txHash, blockNumber: ran.blockNumber },
      })
    },
  )

  // The fake vault's share redeems for 1.05, so 0.13 of a dollar is 0.1238... of a share, rounded up.
  it.each([
    { direction: "in", fee: 130_000_000_000_000_000n },
    { direction: "out", fee: 123_809_523_809_523_810n },
  ] as const)(
    "quotes a move $direction its fee in the burned token, which the route does not keep",
    async ({ direction, fee }) => {
      const routes = routesOver(fakeL1())
      const quote = await routes.quote(await routes.read(VAULT_HOLDING), direction, AMOUNT)
      expect(quote).toMatchObject({ fee, relayerTip: 0n, routed: AMOUNT - fee })
    },
  )

  it("prices a move out's whole burn, the fee it pays in shares included", async () => {
    const routes = routesOver(fakeL1())
    const route = await routes.read(VAULT_HOLDING)
    const out = await routes.quote(route, "out", AMOUNT)
    expect(out.burnOut).toBeGreaterThan(out.expectedOut)
    expect(await routes.quote(route, "in", AMOUNT)).not.toHaveProperty("burnOut")
  })

  it.each(["in", "out"] as const)(
    "builds a move %s's burn that pays its quoted fee to the source's fee jar and tips no one",
    async (direction) => {
      const { routes, route, move } = await moveOn(direction)
      const { fee } = await routes.quote(route, direction, AMOUNT)
      const payload = decodeMultiStepPayload(move.withdrawal.multiStep.operation.userPayload)
      expect(payload.relayerTip).toBe(0n)
      expect(payload.transfers).toEqual([{ amount: fee, recipient: FEE_JAR }])
      expect(move.fee).toBe(fee)
    },
  )

  // Anyone can deposit to the move's commitment on its destination portal (ZKM-1969).
  it("reads the deposit its release's route made, not one another tx made to the commitment", async () => {
    const { l1, routes, route, move, source, destination, releasedIn } = await moveOn("in")
    await l1.deposit(destination, move.recipientCommitment, 9n)
    const ran = await l1.executorRun("in", move.recipientCommitment, {
      assets: [5n],
      deposited: 4n,
      release: { portal: source, withdrawalId: WITHDRAWAL },
    })
    await l1.deposit(destination, move.recipientCommitment, 8n)
    const all = { from: 0n, to: l1.head() }
    expect(await routes.outcome(route, await releasedIn(ran), all)).toMatchObject({
      kind: "ran",
      assets: 5n,
      deposit: { txHash: ran.txHash, deposit: { amount: 4n } },
    })
  })

  // Anyone can submit the release, in a tx of their own that logs a vault event and deposits to the
  // move's commitment before the portal's call, and deposits again after its release.
  it.each(["in", "out"] as const)(
    "reads a move %s's run from its route's logs when another account wraps its release in its own",
    async (direction) => {
      const { l1, routes, route, move, source, releasedIn } = await moveOn(direction)
      const ran = await l1.executorRun(direction, move.recipientCommitment, {
        assets: [5n],
        deposited: 9n,
        release: { portal: source, withdrawalId: WITHDRAWAL },
        ahead: 2n,
        behind: 3n,
      })
      const at = { from: ran.blockNumber, to: ran.blockNumber }
      expect(await routes.outcome(route, await releasedIn(ran), at)).toEqual({
        kind: "ran",
        assets: 5n,
        deposit: { deposit: ran.deposit, txHash: ran.txHash, blockNumber: ran.blockNumber },
      })
    },
  )

  // `recover` takes any portal, so anyone can log `Recovered` for the move's withdrawal, even right
  // after its release in the tx that submits it.
  it.each(["in", "out"] as const)(
    "reads a move %s's run, not a recovery another account forges right after its release",
    async (direction) => {
      const { l1, routes, route, move, source, releasedIn } = await moveOn(direction)
      const ran = await l1.executorRun(direction, move.recipientCommitment, {
        assets: [5n],
        deposited: 9n,
        release: { portal: source, withdrawalId: WITHDRAWAL },
        forged: RECIPIENT,
      })
      const at = { from: ran.blockNumber, to: ran.blockNumber }
      expect(await routes.outcome(route, await releasedIn(ran), at)).toMatchObject({
        kind: "ran",
        assets: 5n,
        deposit: { txHash: ran.txHash, deposit: { amount: 9n } },
      })
    },
  )

  it.each([
    ["in", DAI],
    ["out", VAULT],
  ] as const)(
    "recovers a move %s's withdrawal to an address in its source token, once, which its outcome reads",
    async (direction, token) => {
      const { l1, routes, route, move, releasedIn, recover } = await moveOn(direction)
      const other = await l1.send(await recover(OTHER_WITHDRAWAL))
      const atOther = { from: other.blockNumber, to: other.blockNumber }
      const otherReleased = await releasedIn(other, OTHER_WITHDRAWAL)
      expect(await routes.outcome(route, { ...move, ...otherReleased }, atOther)).toBeUndefined()

      const call = await recover()
      const sent = await l1.send(call)
      const at = { from: sent.blockNumber, to: sent.blockNumber }
      expect(await routes.outcome(route, await releasedIn(sent), at)).toEqual({
        kind: "recovered",
        txHash: sent.txHash,
        to: RECIPIENT,
        token,
        blockNumber: sent.blockNumber,
      })
      expect(await routes.withdrawalSpent(route, direction, WITHDRAWAL)).toBe(true)
      await expect(l1.send(call)).rejects.toThrow()
    },
  )

  // A signed recovery is anyone's to submit, in a tx that first deposits to the move's commitment.
  it("reads a recovery another account submits after a deposit of its own to the commitment", async () => {
    const { l1, routes, route, move, destination, releasedIn, recover } = await moveOn("in")
    const ahead = {
      portal: destination,
      recipientCommitment: move.recipientCommitment,
      amount: 2n,
    }
    const sent = await l1.recoverAhead(await recover(), ahead)
    const at = { from: sent.blockNumber, to: sent.blockNumber }
    expect(await routes.outcome(route, await releasedIn(sent), at)).toMatchObject({
      kind: "recovered",
      txHash: sent.txHash,
      to: RECIPIENT,
    })
  })

  it("refuses as unread a deposit its release's tx made that no vault event precedes", async () => {
    const { l1, routes, route, move, source, releasedIn } = await moveOn("in")
    const ran = await l1.executorRun("in", move.recipientCommitment, {
      assets: [],
      deposited: 9n,
      release: { portal: source, withdrawalId: WITHDRAWAL },
    })
    const at = { from: ran.blockNumber, to: ran.blockNumber }
    await expect(routes.outcome(route, await releasedIn(ran), at)).rejects.toMatchObject({
      code: "move.routeUnread",
    })
  })
})

describe("executorRoutes: a burn that paid an older build's Sky escrow", () => {
  it("is a move of the Sky holding, and no other holding's move or swap", async () => {
    const routes = routesOver(fakeL1())
    const [vault, sky] = [await routes.read(VAULT_HOLDING), await routes.read(SKY_HOLDING)]
    const burn: MoveBurn = {
      txHash: `0x${"01".repeat(32)}`,
      timestampMs: 0,
      withdrawalId: WITHDRAWAL,
      amount: 40n,
      nonce: NONCE,
      recipientCommitment: OTHER_COMMITMENT,
      skyEscrow: RECIPIENT,
    }
    expect(routes.owns(sky, burn)).toBe(true)
    expect(routes.owns(vault, burn)).toBe(false)
    expect(routes.vaultSwap.owns(vault, sky, burn)).toBe(false)
  })
})

describe("executorMoveBurns", () => {
  const DESTINATION = getAddress(`0x${"d5".repeat(20)}`)
  const burn = (n: number): VaultMoveBurn => ({
    txHash: `0x${n.toString(16).padStart(64, "0")}`,
    blockNumber: n,
    withdrawalId: `0x${"1d".repeat(32)}`,
    amount: 40n,
    nonce: NONCE,
    destination: DESTINATION,
    recipientCommitment: OTHER_COMMITMENT,
  })
  const timestampMs = async (block: number) => (block === 9 ? undefined : block * 1_000)

  it("reads each burn as the engine's, stamped with its L2 block's time", async () => {
    const read = await executorMoveBurns({ burns: [burn(3)], unread: ["0xab"] }, timestampMs)
    expect(read).toEqual({
      burns: [
        {
          destination: DESTINATION,
          txHash: burn(3).txHash,
          timestampMs: 3_000,
          withdrawalId: burn(3).withdrawalId,
          amount: 40n,
          nonce: NONCE,
          recipientCommitment: OTHER_COMMITMENT,
        },
      ],
      unread: true,
    })
    expect((await executorMoveBurns({ burns: [], unread: [] }, timestampMs)).unread).toBe(false)
  })

  it("fails the scan when a burn's block time does not read", async () => {
    await expect(
      executorMoveBurns({ burns: [burn(3), burn(9)], unread: [] }, timestampMs),
    ).rejects.toMatchObject({ code: "scan.incomplete" })
  })
})
