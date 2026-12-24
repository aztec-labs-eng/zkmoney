// @vitest-environment node
import { createPace } from "@obsidion/core/cadence"
import { describe, expect, it } from "vitest"
import { decodeFunctionData, getAddress, isAddressEqual, type Address } from "viem"
import { OxidePortalAbi } from "@obsidion/sdk"
import { WITHDRAWAL_DELAYED_THRESHOLD_MS } from "../../../src/core/services/bridge/withdrawalPhases"
import { moveQuotes } from "../../../src/core/services/moves/moveQuotes"
import { openMoves } from "../../../src/core/services/moves/openMoves"
import type { MovesAccount } from "../../../src/core/services/moves/types"
import { MOVE_SCAN_SPAN } from "../../../src/engine/moves/moveScanCursor"
import { moveExitOffer } from "../../../src/engine/feed/feedRules"
import { RELAYER_MAX_PENDING_AGE_MS, selectMoveState } from "../../../src/engine/moves/moveState"
import type { MoveDirection, MoveRecord } from "../../../src/engine/moves/moveTransition"
import { queries } from "../../../src/engine/runtime/query"
import { fixed } from "../../../src/engine/runtime/service"
import { memoryStore } from "../../../src/engine/store/store"
import { DAI_PORTAL, RECOVERY_ACCOUNT, VAULT_HOLDING, VAULT_PORTAL } from "./fixtures"
import {
  MOVE_AMOUNT,
  moveWorld,
  runVaultRoute,
  type MoveWorld,
  type WorldOptions,
} from "./moveWorld"

const VAULT = VAULT_HOLDING.id
const vaultWorld = (opts: WorldOptions = {}) =>
  moveWorld({ balances: { [DAI_PORTAL]: MOVE_AMOUNT, [VAULT_PORTAL]: MOVE_AMOUNT }, ...opts })
const TO = getAddress(`0x${"0d".repeat(20)}`)
const ALL = { from: 0n, to: 10_000n }

const quotesOf = (world: MoveWorld) =>
  moveQuotes(
    queries({
      pace: createPace(),
      visible: memoryStore(true).readonly,
      now: () => world.clock.now,
    }),
    fixed("ports", world.ports),
  )

describe("openMoves", () => {
  it("refuses a holding no rail serves", async () => {
    const world = await moveWorld()
    await expect(quotesOf(world)("fea-none", "in", 100n).read()).rejects.toMatchObject({
      code: "holding.noRoute",
    })
    await expect(world.service.add("fea-none", 100n, "op-1")).rejects.toMatchObject({
      code: "holding.noRoute",
    })
  })

  it("refuses a move into a holding the wallet does not list, and still moves out of it", async () => {
    const world = await vaultWorld({ listed: [] })
    await expect(world.service.add(VAULT, MOVE_AMOUNT, "op-1")).rejects.toMatchObject({
      code: "move.exitOnly",
    })
    expect((await world.moves.view.get()).records).toEqual([])
    expect(await world.account.balance(VAULT_HOLDING.base)).toBe(MOVE_AMOUNT)
    const out = await world.service.withdraw(VAULT, MOVE_AMOUNT, "op-2")
    expect(out).toMatchObject({ direction: "out", phase: "burned" })
  })

  it("refuses a move that would land less than its review showed, before sending", async () => {
    let drop = 0n
    const world = await vaultWorld({
      routes: (routes) => ({
        ...routes,
        quote: async (route, direction, amount) => {
          const quote = await routes.quote(route, direction, amount)
          return { ...quote, conversionOut: quote.conversionOut - drop }
        },
      }),
    })
    const reviewed = await quotesOf(world)(VAULT, "in", MOVE_AMOUNT).read()
    drop = 1n
    await expect(world.service.add(VAULT, MOVE_AMOUNT, "op-1", reviewed)).rejects.toMatchObject({
      code: "move.quoteChanged",
    })
    expect((await world.moves.view.get()).records).toEqual([])
    expect(await world.account.balance(VAULT_HOLDING.base)).toBe(MOVE_AMOUNT)
  })

  it("ends a move cancelled before its burn proves dropped, and burns nothing", async () => {
    const world = await vaultWorld()
    for (const cancelled of [
      world.service.add(VAULT, MOVE_AMOUNT, "op-1", undefined, AbortSignal.abort()),
      world.service.withdraw(VAULT, MOVE_AMOUNT, "op-2", undefined, AbortSignal.abort()),
    ])
      await expect(cancelled).rejects.toThrow()
    const { records } = await world.moves.view.get()
    expect(records.map((move) => move.phase)).toEqual(["dropped", "dropped"])
    expect(await world.account.balance(VAULT_HOLDING.base)).toBe(MOVE_AMOUNT)
  })

  it("hands the caller's watch of an L1 send to the account that sends it", async () => {
    const world = await moveWorld()
    type Watch = (sent: "release" | "recovery") => void
    const { account } = world.ports
    const watched: MovesAccount<Watch> = {
      ...account,
      recovery: {
        ...account.recovery,
        send: (call, to, watch) => (watch?.("recovery"), account.recovery.send(call, to)),
      },
      sendRelease: (build, watch) => (watch?.("release"), account.sendRelease(build)),
    }
    const ports = fixed("ports", { ...world.ports, account: watched })
    const service = await openMoves({ ...world.deps, ports }).ready()
    const seen: string[] = []
    const move = await service.add(VAULT, MOVE_AMOUNT, "op-1")
    world.clock.now += RELAYER_MAX_PENDING_AGE_MS
    await service.run(move.id, (sent) => void seen.push(sent))
    await service.recover(move.id, TO, (sent) => void seen.push(sent))
    expect(seen).toEqual(["release", "recovery"])
  })

  describe("a vault move's recovery", () => {
    const moveOn = (world: MoveWorld, direction: MoveDirection) =>
      direction === "in"
        ? world.service.add(VAULT, MOVE_AMOUNT, "op-1")
        : world.service.withdraw(VAULT, MOVE_AMOUNT, "op-1")
    const burnOf = async (world: MoveWorld, move: MoveRecord) =>
      (await world.withdrawals.get(move.withdrawalLocalId ?? ""))?.l2TxHash ?? ""
    const ROUTE = { assets: 900n, deposit: 900n }

    it.each(["in", "out"] as const)(
      "offers and recovers a move %s whose route never ran, once, and no release pays it again",
      async (direction) => {
        const world = await vaultWorld()
        const move = await moveOn(world, direction)
        // The sheet on the device that burned it: none while the relayer may still release it, then
        // the release with recovery beside it once it is late, ahead of a finalize.
        const burn = await world.withdrawals.get(move.withdrawalLocalId ?? "")
        const offer = () => {
          const now = world.clock.now
          return moveExitOffer({ state: selectMoveState(move, burn, now), burn }, true, now)
        }
        world.clock.now += WITHDRAWAL_DELAYED_THRESHOLD_MS - 1
        expect(offer()).toBeNull()
        world.clock.now += 1
        expect(offer()).toBe("run")

        const txHash = await world.service.recover(move.id, TO)
        const recovered = await world.read(move.id)
        expect(recovered).toMatchObject({ phase: "recovered", recoveredTo: TO })
        expect(recovered.l1?.recoveryTx).toBe(txHash)
        const withdrawalId = await world.withdrawalId(move)
        expect(world.l1.executorRecoveries).toMatchObject([
          { txHash, withdrawalId, recipient: TO, amount: MOVE_AMOUNT },
        ])

        await expect(world.service.recover(move.id, TO)).rejects.toMatchObject({
          code: "move.noRecovery",
        })
        await expect(runVaultRoute(world, move, ROUTE)).rejects.toThrow()
        await world.settle()
        expect((await world.read(move.id)).phase).toBe("recovered")
        expect(world.l1.executorRecoveries).toHaveLength(1)
        expect(world.l1.depositIn(VAULT_PORTAL, move.recipientCommitment, ALL)).toBeUndefined()
      },
    )

    it("refuses a recovery before the release is late or the burn's epoch is proven", async () => {
      const world = await vaultWorld()
      const move = await moveOn(world, "in")
      const burn = await burnOf(world, move)

      world.clock.now += WITHDRAWAL_DELAYED_THRESHOLD_MS - 1
      await expect(world.service.recover(move.id, TO)).rejects.toMatchObject({
        code: "move.noRecovery",
      })
      world.clock.now += 1
      world.l1.unproven.add(burn)
      await expect(world.service.recover(move.id, TO)).rejects.toMatchObject({
        code: "move.notProven",
      })
      expect(world.l1.executorRecoveries).toEqual([])
      expect((await world.read(move.id)).phase).toBe("burned")

      world.l1.unproven.delete(burn)
      await world.service.recover(move.id, TO)
      expect((await world.read(move.id)).phase).toBe("recovered")
    })

    it("refuses a recovery once the relayer released the move, which settles as it ran", async () => {
      const world = await vaultWorld()
      const move = await moveOn(world, "in")
      world.clock.now += RELAYER_MAX_PENDING_AGE_MS
      await runVaultRoute(world, move, ROUTE)

      await expect(world.service.recover(move.id, TO)).rejects.toMatchObject({
        code: "move.noRecovery",
      })
      const released = await world.read(move.id)
      expect(released).toMatchObject({ phase: "depositSeen", assets: 900n })
      expect(world.l1.executorRecoveries).toEqual([])
    })

    it("reads a release more than one search span past the move's cursor before it recovers", async () => {
      const world = await vaultWorld()
      const move = await moveOn(world, "in")
      world.clock.now += RELAYER_MAX_PENDING_AGE_MS
      for (let i = 0; i < 2 * Number(MOVE_SCAN_SPAN) + 5; i++) await world.l1.mine()
      await runVaultRoute(world, move, ROUTE)

      await expect(world.service.recover(move.id, TO)).rejects.toMatchObject({
        code: "move.noRecovery",
      })
      expect((await world.read(move.id)).phase).toBe("depositSeen")
    })

    it("refuses a recovery of a move a settle pass saw run while the command read it", async () => {
      let pass = async () => {}
      const world = await vaultWorld({
        routes: (routes) => ({
          ...routes,
          read: async (holding) => {
            await pass()
            return routes.read(holding)
          },
        }),
      })
      const move = await moveOn(world, "in")
      world.clock.now += RELAYER_MAX_PENDING_AGE_MS
      const { deposit } = await runVaultRoute(world, move, ROUTE)
      world.l1.inTransit.add(deposit.messageKey)
      // The pass saves the run after the command has read the move as burned.
      pass = async () => {
        pass = async () => {}
        await world.settle()
      }

      await expect(world.service.recover(move.id, TO)).rejects.toMatchObject({
        code: "move.noRecovery",
      })
      expect(world.l1.executorRecoveries).toEqual([])
      expect((await world.read(move.id)).phase).toBe("depositSeen")
    })

    it("refuses a recovery the relayer's release overtook while it was signed, and settles the move as released", async () => {
      const first = await vaultWorld()
      let overtake = async () => {}
      const world = await vaultWorld({
        l1: first.l1,
        account: {
          ...first.account,
          recovery: {
            ...first.account.recovery,
            send: async (call, to) => {
              await overtake()
              return first.account.recovery.send(call, to)
            },
          },
        },
      })
      const move = await moveOn(world, "in")
      world.clock.now += RELAYER_MAX_PENDING_AGE_MS
      overtake = async () => void (await runVaultRoute(world, move, ROUTE))

      await expect(world.service.recover(move.id, TO)).rejects.toMatchObject({
        code: "move.noRecovery",
      })
      expect(await world.read(move.id)).toMatchObject({ phase: "depositSeen", assets: 900n })
      expect(world.l1.executorRecoveries).toEqual([])
    })

    it.each(["in", "out"] as const)(
      "sends a move %s's release itself, which pays its tip to the account that sends it",
      async (direction) => {
        const world = await vaultWorld()
        const move = await moveOn(world, direction)
        const burn = await burnOf(world, move)
        world.l1.unproven.add(burn)
        await expect(world.service.run(move.id)).rejects.toMatchObject({ code: "move.notProven" })
        world.l1.unproven.delete(burn)

        await world.service.run(move.id)
        const [sent] = world.l1.sentReleases
        expect(isAddressEqual(sent!.to, direction === "in" ? DAI_PORTAL : VAULT_PORTAL)).toBe(true)
        const { functionName, args } = decodeFunctionData({ abi: OxidePortalAbi, data: sent!.data })
        expect(functionName).toBe("withdraw")
        const [release] = args as [{ withdrawalId: string; relayerPayload: Address }]
        expect(release.withdrawalId).toBe(await world.withdrawalId(move))
        expect(isAddressEqual(release.relayerPayload, RECOVERY_ACCOUNT)).toBe(true)
      },
    )

    it("refuses to send the release of a move a relayer already released", async () => {
      const world = await vaultWorld()
      const move = await moveOn(world, "in")
      await runVaultRoute(world, move, ROUTE)
      await world.settle()
      await expect(world.service.run(move.id)).rejects.toMatchObject({ code: "move.released" })
      expect(world.l1.sentReleases).toEqual([])
    })

    it("settles a released vault move in one pass, from burned to its claim", async () => {
      const world = await vaultWorld()
      const move = await moveOn(world, "in")
      const phases: string[] = []
      const unsubscribe = world.moves.view.subscribe(() =>
        world.moves.view.get().records.forEach((r) => phases.push(r.phase)),
      )
      await runVaultRoute(world, move, ROUTE)
      await world.settle()
      unsubscribe()
      expect(await world.read(move.id)).toMatchObject({ phase: "claimed", assets: 900n })
      expect(phases).not.toContain("released")
    })

    it("reads a recovery another device made as the move's end", async () => {
      const world = await vaultWorld()
      const move = await moveOn(world, "out")
      world.clock.now += RELAYER_MAX_PENDING_AGE_MS
      const txHash = await world.service.recover(move.id, TO)

      const other = await vaultWorld({ l1: world.l1, account: world.account })
      await other.replay()
      await other.settle()
      const [replayed] = (await other.moves.view.get()).records
      expect(replayed).toMatchObject({ phase: "recovered", recoveredTo: TO })
      expect(replayed?.l1?.recoveryTx).toBe(txHash)
    })
  })
})
