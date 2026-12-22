import type { ExecutorHolding } from "@obsidion/core/oxide"
import { bytesToHex, type Address } from "viem"
import { vi } from "vitest"
import { executorRoutes } from "../../../src/core/services/moves/executorRoutes"
import { openMoves } from "../../../src/core/services/moves/openMoves"
import { replayPass } from "../../../src/core/services/moves/replayMoves"
import { settlePass, type MovesDeps } from "../../../src/core/services/moves/settleMoves"
import {
  bindRail,
  type BoundRail,
  type MovePorts,
  type MoveRoutes,
} from "../../../src/core/services/moves/types"
import { openDatabase } from "../../../src/engine/store/database"
import { memoryBackend, type MemoryBackend } from "../../../src/engine/store/memoryBackend"
import { createMoveStore } from "../../../src/engine/moves/moves"
import type { MoveDirection, MoveQuote, MoveRecord } from "../../../src/engine/moves/moveTransition"
import { fixed } from "../../../src/engine/runtime/service"
import { memoryStore } from "../../../src/engine/store/store"
import {
  createWithdrawals,
  newWithdrawalLocalId,
} from "../../../src/engine/withdrawals/withdrawals"
import {
  COMMITMENT,
  DAI_PORTAL,
  ESCROW_TIPS,
  FEED,
  fakeAccount,
  fakeEscrowRoutes,
  fakeL1,
  frontAccount,
  MAIN_EXECUTOR,
  RELEASE_TIP,
  SKY_EXECUTOR,
  SKY_FACTORY,
  SKY_HOLDING,
  SKY_VIEW,
  VAULT_HOLDING,
  type FakeAccount,
  type FakeEscrowHolding,
  type FakeEscrowRoute,
  type FakeL1,
} from "./fixtures"
import { sides } from "./moveRoutesContract"

type EscrowRoutes = MoveRoutes<FakeEscrowHolding, FakeEscrowRoute, MoveQuote>
type VaultRoutes = ReturnType<typeof executorRoutes>

export const L1_START = { number: 7n, timeMs: 1_700_000_000_000 }

export interface WorldOptions {
  l1?: FakeL1
  account?: FakeAccount
  balances?: Record<Address, bigint>
  burns?: "sent" | "refused" | "failed" | "inFlight"
  routes?: (routes: EscrowRoutes) => EscrowRoutes
  vaultRoutes?: (routes: VaultRoutes) => VaultRoutes
  listed?: readonly string[]
  rail?: "skyEscrow" | "executor" | "both"
  unbound?: boolean
  vaults?: readonly ExecutorHolding[]
  backend?: MemoryBackend
  held?: Promise<unknown>
}

export async function moveWorld(opts: WorldOptions = {}) {
  const l1 = opts.l1 ?? fakeL1(L1_START)
  const clock = { now: L1_START.timeMs }
  const now = () => clock.now
  const tab = { activeSince: L1_START.timeMs }
  const db = openDatabase(opts.backend ?? memoryBackend())
  const moves = createMoveStore(db)
  const withdrawals = createWithdrawals({ db, now })
  const account = opts.account ?? fakeAccount(l1, opts.balances ?? { [DAI_PORTAL]: 1_000n }, now)
  const escrow = fakeEscrowRoutes(l1)
  const routes = opts.routes ? opts.routes(escrow) : escrow
  const vaults = opts.vaults ?? [VAULT_HOLDING]
  const both = opts.rail === "both"
  const listedIds = (ids: string[]) => new Set(opts.listed ?? ids)
  const vault: VaultRoutes = {
    ...executorRoutes({ l1: l1.client, eth: { feed: FEED } }),
    commitment: async (secret, recipient) => l1.commitment(secret, recipient),
  }
  const executorRail = bindRail({
    routes: opts.vaultRoutes ? opts.vaultRoutes(vault) : vault,
    holdings: both ? [...vaults, SKY_VIEW] : vaults,
    listed: listedIds([...(both ? [SKY_HOLDING.id] : []), ...vaults.map((h) => h.id)]),
  })
  const escrowRail = bindRail({
    routes,
    holdings: [SKY_HOLDING],
    listed: listedIds([SKY_HOLDING.id, ...(both ? vaults.map((h) => h.id) : [])]),
  })
  const bound =
    opts.rail === "executor" ? [executorRail] : both ? [escrowRail, executorRail] : [escrowRail]
  const rails = memoryStore<readonly BoundRail[]>(opts.unbound ? [] : bound)
  const front = frontAccount(account, withdrawals, now, opts.burns)
  const { held } = opts
  const ports: MovePorts = {
    rails: rails.readonly,
    account: held ? { ...front, burn: async (r, s) => (await held, front.burn(r, s)) } : front,
  }
  const deps = {
    db,
    moves,
    withdrawals,
    now,
    activeSince: () => tab.activeSince,
  } satisfies MovesDeps
  const service = await openMoves({ ...deps, ports: fixed("ports", ports) }).ready()
  const signal = new AbortController().signal
  const read = async (id: string): Promise<MoveRecord> => {
    const record = await moves.get(id)
    if (!record) throw new Error(`no move ${id}`)
    return record
  }
  return {
    l1,
    clock,
    tab,
    db,
    moves,
    withdrawals,
    account,
    ports,
    deps,
    service,
    read,
    settle: () => settlePass({ ...deps, refreshBalance: async () => undefined }, ports, signal),
    replay: () => replayPass(deps, ports, signal),
    bind: () => rails.set(bound),
    withdrawalId: async (move: MoveRecord) =>
      move.withdrawalId ?? (await withdrawals.get(move.withdrawalLocalId ?? ""))?.withdrawalId,
  }
}

export type MoveWorld = Awaited<ReturnType<typeof moveWorld>>

export async function olderSkyMove(
  world: Pick<MoveWorld, "l1" | "account" | "moves" | "withdrawals" | "clock">,
  direction: MoveDirection = "in",
  amount = 100n,
): Promise<MoveRecord> {
  const { l1, account, moves, withdrawals } = world
  const nonce = bytesToHex(crypto.getRandomValues(new Uint8Array(32)))
  const salts = account.salts(nonce, "skyEscrow")
  const recipientCommitment = await l1.commitment(salts.recipient, account.address)
  const tip = ESCROW_TIPS[direction]
  const escrow = { factory: SKY_FACTORY, address: l1.escrowFor(nonce), tip }
  const withdrawalFee = direction === "in" ? l1.withdrawalFee : 0n
  const relayerTip = RELEASE_TIP + tip
  const routed = amount - withdrawalFee - relayerTip
  const quote = {
    routed,
    relayerTip,
    withdrawalFee,
    conversionOut: routed,
    conversionMinOut: routed,
    expectedOut: routed,
    minOut: routed - routed / 100n,
  }
  const startTime = world.clock.now
  const id = newWithdrawalLocalId(startTime)
  const { source } = sides(SKY_HOLDING, direction)
  await moves.apply(id, {
    type: "built",
    record: {
      rail: "skyEscrow",
      escrow,
      id,
      holdingId: SKY_HOLDING.id,
      direction,
      amount,
      nonce,
      recipientCommitment,
      quote,
      scanFrom: await l1.head(),
      startTime,
      withdrawalLocalId: id,
    },
  })
  await withdrawals.create({
    localId: id,
    networkId: "sandbox",
    recipient: escrow.address,
    recipientProvenance: "saved-recipient",
    amount: String(amount),
    tokenSymbol: "DAI",
    tokenDecimals: 18,
    phase: "submitting",
    startTime,
    skyMove: {
      direction,
      factory: SKY_FACTORY,
      recipientCommitment,
      recoveryCommitment: COMMITMENT,
      relayerTip: tip.toString(),
      nonce,
    },
  })
  const burn = account.olderSkyBurn({
    source,
    amount,
    escrow,
    nonce,
    recipientCommitment,
    executor: direction === "in" ? MAIN_EXECUTOR : SKY_EXECUTOR,
  })
  await withdrawals.apply(id, {
    type: "mined",
    l2TxHash: burn.txHash,
    blockNumber: burn.blockNumber,
  })
  const fields = { phase: "finalizing_l1" as const, withdrawalId: burn.withdrawalId }
  await withdrawals.apply(id, { type: "patch", fields })
  const mined = await moves.apply(id, { type: "burnMined" })
  if (!mined) throw new Error(`move ${id} did not take its burn`)
  return mined
}

export const HELD_AMOUNT = 1_000n * 10n ** 18n

export async function heldMove() {
  let free!: () => void
  const world = await moveWorld({
    rail: "executor",
    balances: { [DAI_PORTAL]: HELD_AMOUNT },
    held: new Promise<void>((done) => (free = done)),
  })
  world.clock.now += 60_000
  const adding = world.service.add(VAULT_HOLDING.id, HELD_AMOUNT, "op-1")
  const move = await vi.waitFor(async () => {
    const [saved] = await world.moves.open()
    if (!saved) throw new Error("the move is not saved yet")
    return saved
  })
  return { world, move, adding, free }
}

export async function endAsOlderBuild(
  world: MoveWorld,
  move: MoveRecord,
  ended: "failed" | "dropped",
) {
  const at = world.clock.now
  if (ended === "dropped") return void (await world.moves.apply(move.id, { type: "dropped", at }))
  const failure = { code: "withdrawal.dropped" as const }
  const fields = { phase: "failed" as const, failure }
  await world.withdrawals.apply(move.withdrawalLocalId ?? "", { type: "patch", fields })
  await world.moves.apply(move.id, { type: "failed", failure, at })
}

export async function releaseMove(
  world: Pick<MoveWorld, "l1" | "withdrawalId">,
  move: MoveRecord,
  funds = 97n,
) {
  if (move.rail !== "skyEscrow") throw new Error("the fake releases escrow moves only")
  const withdrawalId = await world.withdrawalId(move)
  if (!withdrawalId) throw new Error(`move ${move.id} has no withdrawal id`)
  const { source } = sides(SKY_HOLDING, move.direction)
  const released = await world.l1.release(source.portal as Address, withdrawalId)
  await world.l1.fund(move.escrow.address, funds)
  return released
}

export async function strangerRun(world: Pick<MoveWorld, "l1">, move: MoveRecord, amount: bigint) {
  if (move.rail !== "skyEscrow") throw new Error("the fake runs escrows only")
  const portal = sides(SKY_HOLDING, move.direction).destination.portal as Address
  return world.l1.run(move, amount, { portal, recipientCommitment: move.recipientCommitment })
}

export async function runRoute(
  world: Pick<MoveWorld, "l1" | "withdrawalId">,
  move: MoveRecord,
  { assets, deposit, gap = 0 }: { assets: bigint; deposit: bigint; gap?: number },
) {
  if (move.rail !== "skyEscrow") throw new Error("the fake runs escrows only")
  const { source, destination } = sides(SKY_HOLDING, move.direction)
  const withdrawalId = await world.withdrawalId(move)
  if (!withdrawalId) throw new Error(`move ${move.id} has no withdrawal id`)
  if (!world.l1.spentOn(source.portal as Address, withdrawalId))
    await world.l1.release(source.portal as Address, withdrawalId)
  for (let i = 0; i < gap; i++) await world.l1.mine()
  const ran = await world.l1.run(move, assets, {
    portal: destination.portal as Address,
    recipientCommitment: move.recipientCommitment,
    amount: deposit,
  })
  const { txHash, blockNumber } = ran
  return { ran, made: { txHash, blockNumber, deposit: ran.deposit } }
}

export async function runVaultRoute(
  world: Pick<MoveWorld, "l1" | "withdrawalId">,
  move: MoveRecord,
  {
    assets,
    deposit,
    ahead,
    forged,
    behind,
  }: { assets: bigint; deposit: bigint; ahead?: bigint; forged?: Address; behind?: bigint },
) {
  if (move.rail !== "executor") throw new Error("not a vault move")
  const { source } = sides(VAULT_HOLDING, move.direction)
  const withdrawalId = await world.withdrawalId(move)
  if (!withdrawalId) throw new Error(`move ${move.id} has no withdrawal id`)
  return world.l1.executorRun(move.direction, move.recipientCommitment, {
    assets: [assets],
    deposited: deposit,
    release: { portal: source.portal as Address, withdrawalId },
    ahead,
    forged,
    behind,
  })
}
