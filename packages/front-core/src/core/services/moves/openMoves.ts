import type { Address, Hash } from "viem"
import { bytesToHex } from "viem"
import { bestEffort, WalletError } from "../../../engine/errors"
import { liveStore } from "../../../engine/store/liveStore"
import { selectMoveState } from "../../../engine/moves/moveState"
import type {
  MoveDirection,
  MoveQuote,
  MoveRail,
  MoveRecord,
} from "../../../engine/moves/moveTransition"
import { service, type Service } from "../../../engine/runtime/service"
import type { ReadonlyStore } from "../../../engine/store/store"
import { newWithdrawalLocalId } from "../../../engine/withdrawals/withdrawals"
import { moveAtHead, onRail, withInto, type MovesDeps } from "./settleMoves"
import {
  startingRail,
  type BoundRail,
  type MovePorts,
  type MoveRoute,
  type RailPorts,
  type RouteHolding,
  type StartingRail,
  type StartingRoutes,
  type VaultSwapRoutes,
} from "./types"

export interface Moves<Watch = never> {
  add(
    holdingId: string,
    amount: bigint,
    operationId: string,
    reviewed?: MoveQuote,
    signal?: AbortSignal,
  ): Promise<MoveRecord>
  withdraw(
    holdingId: string,
    amount: bigint,
    operationId: string,
    reviewed?: MoveQuote,
    signal?: AbortSignal,
  ): Promise<MoveRecord>
  vaultSwap(
    fromId: string,
    toId: string,
    amount: bigint,
    operationId: string,
    reviewed?: MoveQuote,
    signal?: AbortSignal,
  ): Promise<MoveRecord>
  recover(moveId: string, to: Address, watch?: Watch): Promise<Hash>
  run(moveId: string, watch?: Watch): Promise<Hash>
}

const BEFORE_RELEASE: ReadonlySet<MoveRecord["phase"]> = new Set(["burning", "burned"])

const NO_RAILS: readonly BoundRail[] = []

export function boundRails(
  ports: Service<Pick<MovePorts, "rails">>,
): ReadonlyStore<readonly BoundRail[]> {
  const current = () => {
    const state = ports.get()
    return state.status === "ready" ? state.value.rails.get() : NO_RAILS
  }
  return liveStore(current(), {
    whileSubscribed(set) {
      let followed: ReadonlyStore<readonly BoundRail[]> | undefined
      let unfollow = () => {}
      const follow = () => {
        const state = ports.get()
        const rails = state.status === "ready" ? state.value.rails : undefined
        if (rails !== followed) {
          unfollow()
          followed = rails
          unfollow = rails?.subscribe(() => set(current())) ?? (() => {})
        }
        set(current())
      }
      const off = ports.subscribe(follow)
      follow()
      return () => {
        off()
        unfollow()
      }
    },
  })
}

export const recoverableRails = (rails: readonly BoundRail[]): ReadonlySet<MoveRail> =>
  new Set(
    rails.flatMap((bound) =>
      bound(({ routes }) => (routes.recover === undefined ? [] : [routes.rail])),
    ),
  )

export const runnableRails = (rails: readonly BoundRail[]): ReadonlySet<MoveRail> =>
  new Set(
    rails.flatMap((bound) =>
      bound(({ routes }) =>
        routes.run === undefined && routes.releaseCall === undefined ? [] : [routes.rail],
      ),
    ),
  )

export const vaultSwapTargets = (
  rails: readonly BoundRail[],
): ReadonlyMap<string, readonly string[]> =>
  new Map(
    rails.flatMap((bound) =>
      bound((rail) => {
        const { routes, listed } = rail
        if (routes.vaultSwap === undefined) return []
        const holdings = rail.holdings
        const into = holdings.filter((h) => listed.has(h.id)).map((h) => h.id)
        return holdings.map((h): [string, readonly string[]] => [
          h.id,
          into.filter((id) => id !== h.id),
        ])
      }),
    ),
  )

export const selectMoveRecoverable = (
  move: Pick<MoveRecord, "rail" | "phase">,
  rails: ReadonlySet<MoveRail>,
): boolean => BEFORE_RELEASE.has(move.phase) && rails.has(move.rail)

export async function withVaultSwap<T>(
  ports: Pick<MovePorts, "rails">,
  fromId: string,
  toId: string,
  use: <H extends RouteHolding, R extends MoveRoute, Q extends MoveQuote>(
    rail: StartingRail<H, R, Q>,
    vaultSwaps: VaultSwapRoutes<H, R, Q>,
    from: H,
    into: H,
  ) => Promise<T>,
): Promise<T> {
  for (const bound of ports.rails.get()) {
    const run = bound((bare) => {
      const rail = startingRail(bare)
      const holdings = rail?.holdings ?? []
      const from = holdings.find((h) => h.id === fromId)
      const into = holdings.find((h) => h.id === toId)
      const vaultSwaps = rail?.routes.vaultSwap
      if (!rail || !from || !into || !vaultSwaps || toId === fromId) return undefined
      return () => use(rail, vaultSwaps, from, into)
    })
    if (run) return run()
  }
  throw new WalletError("move.noVaultSwap", `${fromId} to ${toId}`)
}

export async function withHolding<T>(
  ports: MovePorts,
  holdingId: string,
  use: <H extends RouteHolding, R extends MoveRoute, Q extends MoveQuote>(
    rail: StartingRail<H, R, Q>,
    holding: H,
  ) => Promise<T>,
): Promise<T> {
  for (const bound of ports.rails.get()) {
    const run = bound((bare) => {
      const rail = startingRail(bare)
      const holding = rail?.holdings.find((h) => h.id === holdingId)
      return rail && holding && (() => use(rail, holding))
    })
    if (run) return run()
  }
  throw new WalletError("holding.noRoute", `no rail starts moves of ${holdingId}`)
}

async function withMove<T>(
  ports: MovePorts,
  move: Pick<MoveRecord, "id" | "holdingId" | "rail">,
  use: <H extends RouteHolding, R extends MoveRoute, Q extends MoveQuote>(
    rail: RailPorts<H, R, Q>,
    holding: H,
  ) => Promise<T>,
): Promise<T> {
  for (const bound of ports.rails.get()) {
    const run = bound((rail) => {
      if (rail.routes.rail !== move.rail) return undefined
      const holding = rail.holdings.find((h) => h.id === move.holdingId)
      return holding && (() => use(rail, holding))
    })
    if (run) return run()
  }
  throw new WalletError("holding.noRoute", `no ${move.rail} holding ${move.holdingId}`)
}

const served = (ports: MovePorts, holdingId: string) =>
  ports.rails.get().some((bound) => bound((rail) => rail.holdings.some((h) => h.id === holdingId)))

function movesOf<Watch>(deps: MovesDeps, ports: MovePorts<Watch>): Moves<Watch> {
  const { account } = ports

  async function burnRelease(record: MoveRecord, holding: RouteHolding) {
    const burn =
      record.withdrawalLocalId === undefined
        ? undefined
        : await deps.withdrawals.get(record.withdrawalLocalId)
    const source = record.direction === "in" ? holding.base : holding.held
    const release = (executor: Address, tipRecipient: Address) => {
      const txHash = burn?.l2TxHash ?? record.replayedFrom
      if (txHash === undefined) throw new WalletError("move.noRecovery", `${record.id}: no burn`)
      return account.releaseArgs({ txHash, source, executor }, tipRecipient)
    }
    return { burn, release }
  }

  async function move<H extends RouteHolding, R extends MoveRoute, Q extends MoveQuote>(
    routes: StartingRoutes<H, R, Q>,
    holding: H,
    direction: MoveDirection,
    amount: bigint,
    operationId: string,
    reviewed: MoveQuote | undefined,
    signal: AbortSignal | undefined,
    into?: { holding: H; vaultSwaps: VaultSwapRoutes<H, R, Q> },
  ): Promise<MoveRecord> {
    const [route, intoRoute] = await Promise.all([
      routes.read(holding),
      into && routes.read(into.holding),
    ])
    const to = into && intoRoute && { ...into, route: intoRoute }
    const [quote, scanFrom] = await Promise.all([
      to ? to.vaultSwaps.quote(route, to.route, amount) : routes.quote(route, direction, amount),
      routes.head(),
    ])
    if (reviewed && quote.conversionOut < reviewed.conversionOut) {
      throw new WalletError(
        "move.quoteChanged",
        `${quote.conversionOut} < ${reviewed.conversionOut}`,
      )
    }
    const nonce = bytesToHex(crypto.getRandomValues(new Uint8Array(32)))
    const salts = account.salts(nonce, holding.rail)
    const recipientCommitment = await routes.commitment(salts.recipient, account.address)
    const recovery = { salt: salts.recovery, account: account.recoveryAccount }
    const args = { direction, amount, from: account.address, nonce, recipientCommitment, recovery }
    const { target, withdrawal, releaseTip, ...rail } = to
      ? to.vaultSwaps.build(route, to.route, args, quote)
      : routes.build(route, args, quote)
    const startTime = deps.now()
    const id = newWithdrawalLocalId(startTime)
    const record = {
      ...rail,
      id,
      holdingId: holding.id,
      direction,
      ...(to ? { intoHoldingId: to.holding.id } : {}),
      amount,
      nonce,
      recipientCommitment,
    }
    const built = await deps.moves.apply(id, {
      type: "built",
      record: { ...record, quote, scanFrom, startTime, withdrawalLocalId: id },
    })
    if (!built) throw new WalletError("invariant", `move ${id} exists`)
    const source = direction === "in" ? holding.base : holding.held
    const request = {
      operationId,
      withdrawalLocalId: id,
      holdingId: holding.id,
      ...(to ? { intoHoldingId: to.holding.id } : {}),
      nonce,
      direction,
      source,
      amount,
      target,
      withdrawal,
      releaseTip,
    }
    try {
      await account.burn(request, signal)
    } catch (error) {
      if (!(await deps.withdrawals.get(id))) {
        await deps.moves.apply(id, { type: "dropped", at: deps.now() })
      }
      throw error
    }
    return (await deps.moves.apply(id, { type: "burnMined" })) ?? built
  }

  return {
    add: (holdingId, amount, operationId, reviewed, signal) =>
      withHolding(ports, holdingId, ({ routes, listed }, holding) => {
        if (!listed.has(holdingId)) throw new WalletError("move.exitOnly", holdingId)
        return move(routes, holding, "in", amount, operationId, reviewed, signal)
      }),
    withdraw: (holdingId, amount, operationId, reviewed, signal) =>
      withHolding(ports, holdingId, ({ routes }, holding) =>
        move(routes, holding, "out", amount, operationId, reviewed, signal),
      ),
    async vaultSwap(fromId, toId, amount, operationId, reviewed, signal) {
      for (const id of [fromId, toId])
        if (!served(ports, id)) throw new WalletError("holding.noRoute", id)
      return withVaultSwap(ports, fromId, toId, ({ routes, listed }, vaultSwaps, from, into) => {
        if (!listed.has(toId)) throw new WalletError("move.exitOnly", toId)
        return move(routes, from, "out", amount, operationId, reviewed, signal, {
          holding: into,
          vaultSwaps,
        })
      })
    },
    async recover(moveId, to, watch) {
      const record = await deps.moves.get(moveId)
      if (!record) throw new WalletError("invariant", `no move ${moveId}`)
      return withMove(ports, record, async (rail, holding) => {
        const { routes } = rail
        const holdings = rail.holdings
        const { recover } = routes
        if (!recover || !onRail(record, routes.rail) || !BEFORE_RELEASE.has(record.phase)) {
          throw new WalletError("move.noRecovery", `${moveId}: ${record.rail}, ${record.phase}`)
        }
        const own = { holding, routes, route: await routes.read(holding) }
        const at =
          (await bestEffort("unknown", withInto(own, record, holdings, routes.read))) ?? own
        const { burn, release } = await burnRelease(record, holding)
        const withdrawalId = record.withdrawalId ?? burn?.withdrawalId
        const spent = async () =>
          withdrawalId !== undefined &&
          (await routes.withdrawalSpent(at.route, record.direction, withdrawalId))
        const { signal } = new AbortController()
        const atHead = async (move: typeof record) =>
          moveAtHead(deps, at, move, await routes.head(), signal)
        const salts = account.salts(record.nonce, record.rail)
        const keys = { salt: salts.recovery, account: account.recoveryAccount, ...account.recovery }
        const recovered = async (txHash: Hash) => {
          await deps.moves.apply(moveId, { type: "recovered", txHash, to, at: deps.now() })
          return txHash
        }

        if (record.rail === "executor") {
          const current = await atHead(record)
          const state = selectMoveState(current, burn, deps.now())
          const waited = state.kind === "delayed"
          if (!BEFORE_RELEASE.has(current.phase) || !waited || (await spent()))
            throw new WalletError("move.noRecovery", `${moveId}: ${current.phase}, ${state.kind}`)
          const call = await recover(at.route, current, keys, to, release)
          try {
            return await recovered(await account.recovery.send(call, to, watch))
          } catch (error) {
            if (!(await bestEffort("unknown", spent()))) throw error
            await bestEffort("unknown", atHead(current))
            throw new WalletError("move.noRecovery", `${moveId}: released first`, { cause: error })
          }
        }

        if (!(await spent())) throw new WalletError("move.noRecovery", `${moveId}: not released`)
        const refuseRun = ({ phase }: Pick<MoveRecord, "phase">) => {
          if (phase === "released" || phase === "depositSeen")
            throw new WalletError("move.escrowRan", moveId)
        }
        const current = await atHead(record)
        refuseRun(current)
        if (!BEFORE_RELEASE.has(current.phase))
          throw new WalletError("move.noRecovery", `${moveId}: ${current.phase}`)
        const call = await recover(at.route, current, keys, to, release)
        const txHash = await account.recovery.send(call, to, watch)
        const after = await bestEffort("unknown", atHead(current))
        if (!after) return txHash
        refuseRun(after)
        return recovered(txHash)
      })
    },

    async run(moveId, watch) {
      const record = await deps.moves.get(moveId)
      if (!record) throw new WalletError("invariant", `no move ${moveId}`)
      const shown = record.rail === "skyEscrow" ? record.escrow.address : undefined
      return withMove(ports, record, async (rail, holding) => {
        const { routes } = rail
        const { releaseCall } = routes
        if (releaseCall && onRail(record, routes.rail)) {
          if (!BEFORE_RELEASE.has(record.phase)) throw new WalletError("move.escrowRan", moveId)
          const route = await routes.read(holding)
          const { release } = await burnRelease(record, holding)
          return account.sendRelease((tip) => releaseCall(route, record, release, tip), watch)
        }
        if (!routes.run || !onRail(record, routes.rail))
          throw new WalletError("invariant", `${moveId}: no run on ${record.rail}`)
        if (!BEFORE_RELEASE.has(record.phase)) throw new WalletError("move.escrowRan", moveId)
        const salts = account.salts(record.nonce, record.rail)
        const keys = { salt: salts.recovery, account: account.recoveryAccount }
        const call = await routes.run(await routes.read(holding), record, keys)
        return account.runRoute(call, shown ?? call.to, watch)
      })
    },
  }
}

export function openMoves<Watch = never>(
  deps: MovesDeps & { ports: Service<MovePorts<Watch>> },
): Service<Moves<Watch>> {
  return service("moves", { from: [deps.ports], retry: "manual" }, async ([ports]) =>
    movesOf(deps, ports),
  )
}
