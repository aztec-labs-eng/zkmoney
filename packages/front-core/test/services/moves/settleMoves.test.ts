// @vitest-environment node
import { describe, expect, it } from "vitest"
import { settlePass } from "../../../src/core/services/moves/settleMoves"
import type { MoveRoutes } from "../../../src/core/services/moves/types"
import { MOVE_SCAN_MARGIN, MOVE_SCAN_SPAN } from "../../../src/engine/moveScanCursor"
import type { MoveStore } from "../../../src/engine/moves"
import { WITHDRAWAL_SUBMIT_TIMEOUT_MS } from "../../../src/engine/withdrawals"
import { SKY_HOLDING } from "./fixtures"
import { moveWorld, runRoute, type MoveWorld } from "./moveWorld"

const SKY = SKY_HOLDING.id

/** Mines `n` empty blocks. */
async function mine(world: Pick<MoveWorld, "l1">, n: number) {
  for (let i = 0; i < n; i++) await world.l1.mine()
}

describe("settlePass", () => {
  it("carries a move in and back out on the escrow rail, claiming each deposit once", async () => {
    const world = await moveWorld()
    const { service, account, settle, read } = world
    const into = await service.add(SKY, 100n, "op-in")
    expect(into).toMatchObject({ phase: "burned", quote: { routed: 97n } })
    expect(await account.balance(SKY_HOLDING.base)).toBe(900n)

    await settle()
    expect(await read(into.id)).toMatchObject({
      phase: "burned",
      observed: { maxDeposit: 10n ** 24n },
    })

    const { made } = await runRoute(world, into, { assets: 97n, deposit: 90n })
    await settle()
    expect(await read(into.id)).toMatchObject({
      phase: "claimed",
      assets: 97n,
      deposit: { amount: 90n },
      l1: { depositTx: made.txHash },
      endTime: world.clock.now,
    })
    await settle()
    expect(await account.balance(SKY_HOLDING.held)).toBe(90n)

    const out = await service.withdraw(SKY, 90n, "op-out")
    await runRoute(world, out, { assets: 95n, deposit: 94n })
    await settle()
    expect(await read(out.id)).toMatchObject({ phase: "claimed", assets: 95n })
    expect(await account.balance(SKY_HOLDING.held)).toBe(0n)
    expect(await account.balance(SKY_HOLDING.base)).toBe(994n)
  })

  it("finds a deposit a reorg moved behind the last head, since the cursor keeps the margin", async () => {
    let hidden = true
    const world = await moveWorld({
      routes: (routes): MoveRoutes => ({
        ...routes,
        findDeposit: async (...args) => (hidden ? undefined : routes.findDeposit(...args)),
      }),
    })
    const move = await world.service.add(SKY, 100n, "op-1")
    const { made } = await runRoute(world, move, { assets: 97n, deposit: 90n, gap: 100 })
    await mine(world, 10)
    const head = world.l1.head()

    await world.settle()
    const searched = await world.read(move.id)
    expect(searched).toMatchObject({ phase: "released", scannedTo: head - MOVE_SCAN_MARGIN })
    expect(searched.scannedTo).toBeLessThan(made.blockNumber)

    hidden = false
    await world.settle()
    expect(await world.read(move.id)).toMatchObject({ phase: "claimed" })
  })

  it("commits a move's release and its cursor together or not at all", async () => {
    const world = await moveWorld()
    const move = await world.service.add(SKY, 100n, "op-1")
    // The deposit lands past the first span, so the pass that sees the run records a cursor.
    const gap = Number(MOVE_SCAN_SPAN + MOVE_SCAN_MARGIN)
    await runRoute(world, move, { assets: 97n, deposit: 90n, gap })
    const { moves } = world.deps
    // The pass's write stops at the cursor, as a crash between the two writes would.
    const crashing: MoveStore = {
      ...moves,
      apply: (id, event, w) =>
        event.type === "scanned" ? Promise.reject(new Error("crash")) : moves.apply(id, event, w),
    }
    const crashed = { ...world.deps, moves: crashing }
    await expect(settlePass(crashed, world.ports, new AbortController().signal)).rejects.toThrow()
    expect(await world.read(move.id)).toMatchObject({ phase: "burned" })
    expect((await world.read(move.id)).scannedTo).toBeUndefined()

    await world.settle()
    expect(await world.read(move.id)).toMatchObject({
      phase: "released",
      scannedTo: move.scanFrom + MOVE_SCAN_SPAN - 1n,
    })
  })

  it("searches a move older than one span a span a pass until it finds the run", async () => {
    const world = await moveWorld()
    const move = await world.service.add(SKY, 100n, "op-1")
    await mine(world, 2 * Number(MOVE_SCAN_SPAN) + 5)
    await runRoute(world, move, { assets: 97n, deposit: 90n })
    await mine(world, Number(MOVE_SCAN_MARGIN))

    await world.settle()
    expect(await world.read(move.id)).toMatchObject({
      phase: "burned",
      scannedTo: move.scanFrom + MOVE_SCAN_SPAN - 1n,
    })
    await world.settle()
    expect(await world.read(move.id)).toMatchObject({
      phase: "burned",
      scannedTo: move.scanFrom + 2n * MOVE_SCAN_SPAN - 1n,
    })
    await world.settle()
    expect(await world.read(move.id)).toMatchObject({ phase: "claimed" })
  })

  it("spends a fixed number of reads per open move, and reads the head once a pass", async () => {
    const calls: Record<string, number> = {}
    const counted = (routes: MoveRoutes): MoveRoutes =>
      Object.fromEntries(
        Object.entries(routes).map(([name, read]) => [
          name,
          (...args: unknown[]) => {
            calls[name] = (calls[name] ?? 0) + 1
            return (read as (...a: unknown[]) => unknown)(...args)
          },
        ]),
      ) as unknown as MoveRoutes
    const world = await moveWorld({ routes: counted })
    const waiting = await world.service.add(SKY, 100n, "op-1")
    const ran = [
      await world.service.add(SKY, 100n, "op-2"),
      await world.service.add(SKY, 100n, "op-3"),
    ]
    for (const move of ran) await runRoute(world, move, { assets: 97n, deposit: 90n })
    for (const key of Object.keys(calls)) delete calls[key]

    await world.settle()
    // Waiting: its route, its release. Run: its route, its release, its run, its deposit.
    expect(calls).toEqual({ head: 1, read: 3, released: 3, outcome: 2, findDeposit: 2, limits: 1 })
    expect((await world.read(waiting.id)).phase).toBe("burned")
    for (const move of ran) expect((await world.read(move.id)).phase).toBe("claimed")
  })
})

describe("a move whose burn never went out", () => {
  it("ends dropped when the burn is refused before its record is seeded", async () => {
    const world = await moveWorld({ burns: "refused" })
    await expect(world.service.add(SKY, 100n, "op-1")).rejects.toThrow()
    const [move] = (await world.moves.view.get()).records
    expect(move).toMatchObject({ phase: "dropped", endTime: world.clock.now })
    expect(await world.moves.open()).toEqual([])
  })

  it("stays burning while its record may still be seeded, then ends dropped", async () => {
    const world = await moveWorld()
    const sent = await world.service.add(SKY, 100n, "op-1")
    // Saved, then the tab closed before the burn's record was seeded.
    const { phase, l1, ...built } = sent
    const id = "wdraw_unseeded"
    const record = { ...built, id, withdrawalLocalId: id, quote: sent.quote ?? built.quote! }
    await world.moves.apply(id, { type: "built", record })

    world.clock.now += WITHDRAWAL_SUBMIT_TIMEOUT_MS - 1
    await world.settle()
    expect((await world.read(id)).phase).toBe("burning")
    world.clock.now += 1
    await world.settle()
    expect(await world.read(id)).toMatchObject({ phase: "dropped", endTime: world.clock.now })
  })

  it("fails with its burn when the burn's record failed", async () => {
    const world = await moveWorld({ burns: "failed" })
    await expect(world.service.add(SKY, 100n, "op-1")).rejects.toThrow()
    const [built] = (await world.moves.view.get()).records
    expect(built?.phase).toBe("burning")
    await world.settle()
    expect(await world.read(built?.id ?? "")).toMatchObject({
      phase: "failed",
      failure: { code: "withdrawal.failed" },
    })
  })
})
