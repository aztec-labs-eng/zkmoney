import type { Address, Hash } from "viem"
import { bytesToHex } from "viem"
import { bestEffort, WalletError } from "../../../engine/errors"
import { liveStore } from "../../../engine/store/liveStore"
import { selectMoveState } from "../../../engine/moves/moveState"
import type { MoveDirection, MoveQuote, MoveRecord } from "../../../engine/moves/moveTransition"
import { service, type Service } from "../../../engine/runtime/service"
import type { ReadonlyStore } from "../../../engine/store/store"
import { newWithdrawalLocalId } from "../../../engine/withdrawals/withdrawals"
import { moveAtHead, withInto, type MovesDeps } from "./settleMoves"
import type {
  BoundRail,
  MovePorts,
  MoveRoute,
  MoveRoutes,
  RailPorts,
  RouteHolding,
  VaultSwapRoutes,
} from "./types"

/**
 * The commands a view's flow runs on the account's moves. A `watch` goes to the account that makes
 * the command's L1 send.
 */
export interface Moves<Watch = never> {
  /**
   * Moves `amount` of the base's token into the holding; resolves once its burn is mined. Refuses
   * a holding the wallet does not list with `move.exitOnly`. With `reviewed`, refuses with
   * `move.quoteChanged` before anything is sent when less would now land.
   * An abort of `signal` before the burn proves sends nothing, and the move ends `dropped`.
   */
  add(
    holdingId: string,
    amount: bigint,
    operationId: string,
    reviewed?: MoveQuote,
    signal?: AbortSignal,
  ): Promise<MoveRecord>
  /** Moves `amount` of the holding's token to its base, as `add` does. */
  withdraw(
    holdingId: string,
    amount: bigint,
    operationId: string,
    reviewed?: MoveQuote,
    signal?: AbortSignal,
  ): Promise<MoveRecord>
  /**
   * Moves `amount` of `fromId`'s token into `toId` in one burn, as `add` does. Refuses with
   * `move.noVaultSwap` when the two are not on one rail that swaps, and with `move.exitOnly` when
   * the wallet does not list `toId`.
   */
  vaultSwap(
    fromId: string,
    toId: string,
    amount: bigint,
    operationId: string,
    reviewed?: MoveQuote,
    signal?: AbortSignal,
  ): Promise<MoveRecord>
  /**
   * Sends the move's funds back to `to` on L1; resolves to the mined recovery's hash. Refused with
   * `move.noRecovery` until the release is late, and once it was sent: the recovery makes the
   * release, in place of the route. Reads the move up to the L1 head before it sends.
   */
  recover(moveId: string, to: Address, watch?: Watch): Promise<Hash>
  /**
   * Sends the move's release, which runs its route, as its relayer would; resolves to the mined
   * release's hash. Refused with `move.notProven` until the burn's epoch is proven on L1, and with
   * `move.released` once the release was sent.
   */
  run(moveId: string, watch?: Watch): Promise<Hash>
}

const BEFORE_RELEASE: ReadonlySet<MoveRecord["phase"]> = new Set(["burning", "burned"])

const NO_RAILS: readonly BoundRail[] = []

/**
 * The rails `ports` binds: none until they are built, then their rails store, as it changes. What
 * a view or a task's `on` reads.
 */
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

/**
 * The holdings each holding can swap into: served by its rail, listed, and not itself. What `Moves.vaultSwap` accepts.
 */
export const vaultSwapTargets = (
  rails: readonly BoundRail[],
): ReadonlyMap<string, readonly string[]> =>
  new Map(
    rails.flatMap((bound) =>
      bound((rail) => {
        const { holdings, listed } = rail
        const into = holdings.filter((h) => listed.has(h.id)).map((h) => h.id)
        return holdings.map((h): [string, readonly string[]] => [
          h.id,
          into.filter((id) => id !== h.id),
        ])
      }),
    ),
  )

/**
 * Runs `use` with the rail that swaps `fromId` into `toId`, and both holdings in its port's
 * types: the rail that serves both, whichever rail moves each in and out. Refuses with
 * `move.noVaultSwap` when no rail does.
 */
export async function withVaultSwap<T>(
  ports: Pick<MovePorts, "rails">,
  fromId: string,
  toId: string,
  use: <H extends RouteHolding, R extends MoveRoute, Q extends MoveQuote>(
    rail: RailPorts<H, R, Q>,
    vaultSwaps: VaultSwapRoutes<R, Q>,
    from: H,
    into: H,
  ) => Promise<T>,
): Promise<T> {
  for (const bound of ports.rails.get()) {
    const run = bound((rail) => {
      const from = rail.holdings.find((h) => h.id === fromId)
      const into = rail.holdings.find((h) => h.id === toId)
      if (!from || !into || toId === fromId) return undefined
      return () => use(rail, rail.routes.vaultSwap, from, into)
    })
    if (run) return run()
  }
  throw new WalletError("move.noVaultSwap", `${fromId} to ${toId}`)
}

/** Runs `use` with the rail that serves the holding `holdingId`, in its port's types, and it. */
export async function withHolding<T>(
  ports: MovePorts,
  holdingId: string,
  use: <H extends RouteHolding, R extends MoveRoute, Q extends MoveQuote>(
    rail: RailPorts<H, R, Q>,
    holding: H,
  ) => Promise<T>,
): Promise<T> {
  for (const bound of ports.rails.get()) {
    const run = bound((rail) => {
      const holding = rail.holdings.find((h) => h.id === holdingId)
      return holding && (() => use(rail, holding))
    })
    if (run) return run()
  }
  throw new WalletError("holding.noRoute", `no rail serves ${holdingId}`)
}

/** Whether a rail serves a holding `holdingId`. */
const served = (ports: MovePorts, holdingId: string) =>
  ports.rails.get().some((bound) => bound((rail) => rail.holdings.some((h) => h.id === holdingId)))

function movesOf<Watch>(deps: MovesDeps, ports: MovePorts<Watch>): Moves<Watch> {
  const { account } = ports

  /**
   * The burn's record, where this device made the move, and the builder of the burn's release
   * arguments, which a replayed move reads from its own burn.
   */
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

  /**
   * Builds the move through its port, saves it, then burns. With `into`, a swap from `holding`
   * into `into.holding`.
   */
  async function move<H extends RouteHolding, R extends MoveRoute, Q extends MoveQuote>(
    routes: MoveRoutes<H, R, Q>,
    holding: H,
    direction: MoveDirection,
    amount: bigint,
    operationId: string,
    reviewed: MoveQuote | undefined,
    signal: AbortSignal | undefined,
    into?: { holding: H; vaultSwaps: VaultSwapRoutes<R, Q> },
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
    const salts = account.salts(nonce)
    const recipientCommitment = await routes.commitment(salts.recipient, account.address)
    const recovery = { salt: salts.recovery, account: account.recoveryAccount }
    const args = { direction, amount, from: account.address, nonce, recipientCommitment, recovery }
    const { target, withdrawal, releaseTip } = to
      ? to.vaultSwaps.build(route, to.route, args, quote)
      : routes.build(route, args, quote)
    const startTime = deps.now()
    const id = newWithdrawalLocalId(startTime)
    const record = {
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
      // A burn whose record was dropped never went out; one kept settles through it.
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
      return withHolding(ports, record.holdingId, async ({ routes, holdings }, holding) => {
        if (!BEFORE_RELEASE.has(record.phase))
          throw new WalletError("move.noRecovery", `${moveId}: ${record.phase}`)
        const own = { holding, routes, route: await routes.read(holding) }
        // Recovery pays the source's shares: a swap's destination it cannot read leaves it that.
        const at =
          (await bestEffort("unknown", withInto(own, record, holdings, routes.read))) ?? own
        const { burn, release } = await burnRelease(record, holding)
        const withdrawalId = record.withdrawalId ?? burn?.withdrawalId
        const spent = async () =>
          withdrawalId !== undefined &&
          (await routes.withdrawalSpent(at.route, record.direction, withdrawalId))
        // The command has no run to abort its reads.
        const { signal } = new AbortController()
        const atHead = async (move: MoveRecord) =>
          moveAtHead(deps, at, move, await routes.head(), signal)
        const salts = account.salts(record.nonce)
        const keys = { salt: salts.recovery, account: account.recoveryAccount, ...account.recovery }
        // A route that cannot run reverts its release, so the withdrawal waits unspent and the
        // recovery releases it. It is offered once the release is late; a relayer that releases
        // first reverts it.
        const current = await atHead(record)
        const state = selectMoveState(current, burn, deps.now())
        const waited = state.kind === "delayed"
        if (!BEFORE_RELEASE.has(current.phase) || !waited || (await spent()))
          throw new WalletError("move.noRecovery", `${moveId}: ${current.phase}, ${state.kind}`)
        const call = await routes.recover(at.route, current, keys, to, release)
        try {
          const txHash = await account.recovery.send(call, to, watch)
          // The settle pass may have saved the same recovery from L1 first; the transition keeps one.
          await deps.moves.apply(moveId, { type: "recovered", txHash, to, at: deps.now() })
          return txHash
        } catch (error) {
          // A release that spent the withdrawal first reverts the recovery; the move settles.
          if (!(await bestEffort("unknown", spent()))) throw error
          await bestEffort("unknown", atHead(current))
          throw new WalletError("move.noRecovery", `${moveId}: released first`, { cause: error })
        }
      })
    },

    // The settle pass reads the run from L1, as it reads a relayer's.
    async run(moveId, watch) {
      const record = await deps.moves.get(moveId)
      if (!record) throw new WalletError("invariant", `no move ${moveId}`)
      return withHolding(ports, record.holdingId, async ({ routes }, holding) => {
        if (!BEFORE_RELEASE.has(record.phase)) throw new WalletError("move.released", moveId)
        // A swap's release pays out of its source, as its recovery does.
        const route = await routes.read(holding)
        const { release } = await burnRelease(record, holding)
        return account.sendRelease((tip) => routes.releaseCall(route, record, release, tip), watch)
      })
    },
  }
}

/** The account's moves, built once the ports are bound and rebuilt when they change. */
export function openMoves<Watch = never>(
  deps: MovesDeps & { ports: Service<MovePorts<Watch>> },
): Service<Moves<Watch>> {
  return service("moves", { from: [deps.ports], retry: "manual" }, async ([ports]) =>
    movesOf(deps, ports),
  )
}
