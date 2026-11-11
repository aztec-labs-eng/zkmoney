// @vitest-environment node
import { describe, expect, it } from "vitest"
import { getAddress } from "viem"
import { recoverableRails, selectMoveRecoverable } from "../../../src/core/services/moves/openMoves"
import { RELAYER_MAX_PENDING_AGE_MS, selectMoveState } from "../../../src/engine/moveState"
import { MOVE_SCAN_MARGIN } from "../../../src/engine/moveScanCursor"
import type { MoveRecord } from "../../../src/engine/moveTransition"
import type { BoundRail } from "../../../src/core/services/moves/types"
import {
  DAI_PORTAL,
  SKY_HOLDING,
  VAULT_B_HOLDING,
  VAULT_B_PORTAL,
  VAULT_HOLDING,
  VAULT_PORTAL,
} from "./fixtures"
import { moveWorld, type MoveWorld, type WorldOptions } from "./moveWorld"

const A = VAULT_HOLDING.id
const B = VAULT_B_HOLDING.id
const AMOUNT = 1_000n * 10n ** 18n
const TO = getAddress(`0x${"0d".repeat(20)}`)
const ALL = { from: 0n, to: 10_000n }
const RUN = { redeemed: 1_040n, took: 1_040n, deposited: 990n }

const switchWorld = (opts: WorldOptions = {}) =>
  moveWorld({
    rail: "executor",
    vaults: [VAULT_HOLDING, VAULT_B_HOLDING],
    balances: { [DAI_PORTAL]: 0n, [VAULT_PORTAL]: AMOUNT },
    ...opts,
  })

/** What the relayer does for a switch: one tx from A's release to B's portal deposit. */
async function runSwitch(world: MoveWorld, move: MoveRecord) {
  const withdrawalId = await world.withdrawalId(move)
  if (!withdrawalId) throw new Error(`move ${move.id} has no withdrawal id`)
  return world.l1.executorSwitch(move.recipientCommitment, {
    ...RUN,
    release: { portal: VAULT_PORTAL, withdrawalId },
  })
}

const stateOf = async (world: MoveWorld, move: MoveRecord) =>
  selectMoveState(
    await world.read(move.id),
    await world.withdrawals.get(move.withdrawalLocalId ?? ""),
    world.clock.now,
  )

describe("a switch between two vaults", () => {
  it("burns A's shares once and claims B's, its record a move out of A into B", async () => {
    const world = await switchWorld()
    const move = await world.service.switch(A, B, AMOUNT, "op-1")
    expect(move).toMatchObject({
      holdingId: A,
      intoHoldingId: B,
      direction: "out",
      rail: "executor",
      destination: VAULT_B_PORTAL,
      amount: AMOUNT,
      phase: "burned",
    })
    expect(move.quote?.out).toEqual({
      minOut: expect.any(BigInt),
      conversionMinOut: expect.any(BigInt),
    })
    expect(await world.account.balance(VAULT_HOLDING.held)).toBe(0n)

    await runSwitch(world, move)
    await world.settle()
    expect(await world.read(move.id)).toMatchObject({
      phase: "claimed",
      assets: RUN.took,
      deposit: { amount: RUN.deposited },
    })
    expect(await world.account.balance(VAULT_B_HOLDING.held)).toBe(RUN.deposited)
    expect(await world.account.balance(VAULT_HOLDING.base)).toBe(0n)
  })

  it("holds a switch the relayer has not released to no vault's limits, and delays it only once the relayer gives up", async () => {
    const world = await switchWorld()
    world.l1.limits = { maxDeposit: 0n, maxRedeem: 0n }
    const move = await world.service.switch(A, B, AMOUNT, "op-1")
    await world.settle()
    expect((await world.read(move.id)).observed).toBeUndefined()
    expect(await stateOf(world, move)).toEqual({ kind: "pending" })

    world.clock.now += RELAYER_MAX_PENDING_AGE_MS
    expect(await stateOf(world, move)).toEqual({
      kind: "delayed",
      reason: "relayerDropped",
      dropped: true,
    })
  })

  it("claims a switch the relayer ran while the deployment did not serve B, once it serves B again", async () => {
    const world = await switchWorld()
    world.l1.limits = { maxDeposit: 0n, maxRedeem: 0n }
    const move = await world.service.switch(A, B, AMOUNT, "op-1")
    const served = world.ports.rails.get()
    const withoutB = await moveWorld({ l1: world.l1, account: world.account, rail: "executor" })
    world.ports.rails = { ...world.ports.rails, get: () => withoutB.ports.rails.get() }
    await runSwitch(world, move)
    for (let i = 0n; i <= MOVE_SCAN_MARGIN; i++) await world.l1.mine()
    await world.settle()
    const held = await world.read(move.id)
    expect(held.phase).toBe("burned")
    expect(held.observed).toBeUndefined()
    expect(held.scannedTo).toBe(move.scannedTo)

    world.ports.rails = { ...world.ports.rails, get: () => served }
    await world.settle()
    expect(await world.read(move.id)).toMatchObject({
      phase: "claimed",
      deposit: { amount: RUN.deposited },
    })
  })

  it("recovers a stuck switch as A's shares, and nothing lands in B", async () => {
    const world = await switchWorld()
    const move = await world.service.switch(A, B, AMOUNT, "op-1")
    expect(selectMoveRecoverable(move, recoverableRails(world.ports.rails.get()))).toBe(true)
    await expect(world.service.recover(move.id, TO)).rejects.toMatchObject({
      code: "move.noRecovery",
    })
    world.clock.now += RELAYER_MAX_PENDING_AGE_MS

    const txHash = await world.service.recover(move.id, TO)
    expect(await world.read(move.id)).toMatchObject({ phase: "recovered", recoveredTo: TO })
    expect(world.l1.executorRecoveries).toMatchObject([
      { txHash, withdrawalId: await world.withdrawalId(move), recipient: TO, amount: AMOUNT },
    ])
    await world.settle()
    expect((await world.read(move.id)).phase).toBe("recovered")
    expect(world.l1.depositIn(VAULT_B_PORTAL, move.recipientCommitment, ALL)).toBeUndefined()
  })

  it("recovers a stuck switch as A's shares once the deployment no longer serves B", async () => {
    const world = await switchWorld()
    const move = await world.service.switch(A, B, AMOUNT, "op-1")
    const withoutB = await moveWorld({ l1: world.l1, account: world.account, rail: "executor" })
    world.ports.rails = { ...world.ports.rails, get: () => withoutB.ports.rails.get() }
    await world.settle()
    world.clock.now += RELAYER_MAX_PENDING_AGE_MS

    const txHash = await world.service.recover(move.id, TO)
    expect(await world.read(move.id)).toMatchObject({ phase: "recovered", recoveredTo: TO })
    expect(world.l1.executorRecoveries).toMatchObject([{ txHash, recipient: TO, amount: AMOUNT }])
  })

  it("recovers a stuck switch as A's shares when B's route cannot be read", async () => {
    const world = await switchWorld()
    const move = await world.service.switch(A, B, AMOUNT, "op-1")
    const rails = world.ports.rails.get().map(
      (bound): BoundRail =>
        (use) =>
          bound((rail) =>
            use({
              ...rail,
              routes: {
                ...rail.routes,
                read: (holding) =>
                  holding.id === B
                    ? Promise.reject(new Error("B unread"))
                    : rail.routes.read(holding),
              },
            }),
          ),
    )
    world.ports.rails = { ...world.ports.rails, get: () => rails }
    world.clock.now += RELAYER_MAX_PENDING_AGE_MS

    const txHash = await world.service.recover(move.id, TO)
    expect(await world.read(move.id)).toMatchObject({ phase: "recovered", recoveredTo: TO })
    expect(world.l1.executorRecoveries).toMatchObject([{ txHash, recipient: TO, amount: AMOUNT }])
  })

  it("finds a switch's burn on a fresh device, as a move out of A into B, and claims B's shares", async () => {
    const world = await switchWorld()
    const move = await world.service.switch(A, B, AMOUNT, "op-1")
    await runSwitch(world, move)

    const other = await switchWorld({ l1: world.l1, account: world.account })
    expect(await other.replay()).toMatchObject({ written: 1, skipped: 0 })
    await other.settle()
    const [replayed] = (await other.moves.view.get()).records
    expect(replayed).toMatchObject({
      holdingId: A,
      intoHoldingId: B,
      direction: "out",
      destination: VAULT_B_PORTAL,
      nonce: move.nonce,
      phase: "claimed",
      assets: RUN.took,
    })
    expect(await world.account.balance(VAULT_B_HOLDING.held)).toBe(RUN.deposited)
  })

  it("offers a stuck switch a fresh device finds for recovery, and recovers A's shares", async () => {
    const world = await switchWorld()
    const move = await world.service.switch(A, B, AMOUNT, "op-1")
    const other = await switchWorld({ l1: world.l1, account: world.account })
    await other.replay()
    const [replayed] = (await other.moves.view.get()).records
    if (!replayed) throw new Error("no replayed switch")
    expect(replayed).toMatchObject({ intoHoldingId: B, phase: "burned" })
    expect(selectMoveRecoverable(replayed, recoverableRails(other.ports.rails.get()))).toBe(true)

    other.clock.now += RELAYER_MAX_PENDING_AGE_MS
    const txHash = await other.service.recover(replayed.id, TO)
    expect(await other.read(replayed.id)).toMatchObject({ phase: "recovered", recoveredTo: TO })
    expect(other.l1.executorRecoveries).toMatchObject([
      { txHash, withdrawalId: await world.withdrawalId(move), recipient: TO, amount: AMOUNT },
    ])
  })

  it("refuses a switch into a holding the wallet does not list, or no rail serves", async () => {
    const world = await switchWorld({ listed: [A] })
    await expect(world.service.switch(A, B, AMOUNT, "op-1")).rejects.toMatchObject({
      code: "move.exitOnly",
    })
    await expect(world.service.switch(A, "fea-none", AMOUNT, "op-1")).rejects.toMatchObject({
      code: "holding.noRoute",
    })
    await expect(world.service.switch(A, A, AMOUNT, "op-1")).rejects.toMatchObject({
      code: "move.noSwitch",
    })
    expect(await world.moves.open()).toEqual([])
  })

  it("refuses a switch between holdings on two rails", async () => {
    const vaults = await switchWorld()
    const world = await moveWorld({ l1: vaults.l1, account: vaults.account })
    const rails = [...world.ports.rails.get(), ...vaults.ports.rails.get()]
    world.ports.rails = { ...world.ports.rails, get: () => rails }
    await expect(world.service.switch(SKY_HOLDING.id, A, 10n, "op-1")).rejects.toMatchObject({
      code: "move.noSwitch",
    })
    expect(await world.moves.open()).toEqual([])
  })
})
