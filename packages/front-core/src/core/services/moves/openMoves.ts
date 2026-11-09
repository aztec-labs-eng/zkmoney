import type { Address, Hash } from "viem"
import { bytesToHex } from "viem"
import { WalletError } from "../../../engine/errors"
import type { MoveDirection, MoveQuote, MoveRecord } from "../../../engine/moveTransition"
import { service, type Service } from "../../../engine/service"
import { newWithdrawalLocalId } from "../../../engine/withdrawals"
import { onRail, type MovesDeps } from "./settleMoves"
import type { MovePorts, MoveRoute, MoveRoutes, RouteHolding } from "./types"

/** What a view's flow does with the account's moves. */
export interface Moves {
  /** The holdings a move can run through: every bound rail's. */
  list(): readonly RouteHolding[]
  /** The account's balances on the holding's two bridges, and what its held balance redeems for. */
  balance(holdingId: string): Promise<{ held: bigint; value: bigint; base: bigint }>
  quote(holdingId: string, direction: MoveDirection, amount: bigint): Promise<MoveQuote>
  /** Moves `amount` of the base's token into the holding; resolves once its burn is mined. */
  add(holdingId: string, amount: bigint, operationId: string): Promise<MoveRecord>
  /** Moves `amount` of the holding's token to its base; resolves once its burn is mined. */
  withdraw(holdingId: string, amount: bigint, operationId: string): Promise<MoveRecord>
  /** The move's rail can send its funds back, and its route has not run. */
  recoverable(move: Pick<MoveRecord, "rail" | "phase">): boolean
  /** Sends the move's funds back to `to` on L1; resolves to the mined recovery's hash. */
  recover(moveId: string, to: Address): Promise<Hash>
}

const BEFORE_RELEASE: ReadonlySet<MoveRecord["phase"]> = new Set(["burning", "burned"])

/** Runs `use` with the holding `holdingId` names and its rail's port, in the port's types. */
async function withHolding<T>(
  ports: MovePorts,
  holdingId: string,
  use: <H extends RouteHolding, R extends MoveRoute, Q extends MoveQuote>(
    routes: MoveRoutes<H, R, Q>,
    holding: H,
  ) => Promise<T>,
): Promise<T> {
  for (const bound of ports.rails) {
    const run = bound(({ routes, holdings }) => {
      const holding = holdings.find((h) => h.id === holdingId)
      return holding && (() => use(routes, holding))
    })
    if (run) return run()
  }
  throw new WalletError("holding.noRoute", `no holding ${holdingId}`)
}

function movesOf(deps: MovesDeps, ports: MovePorts): Moves {
  const { account } = ports

  /** Builds the move through its port, saves it, then burns. */
  async function move<H extends RouteHolding, R extends MoveRoute, Q extends MoveQuote>(
    routes: MoveRoutes<H, R, Q>,
    holding: H,
    direction: MoveDirection,
    amount: bigint,
    operationId: string,
  ): Promise<MoveRecord> {
    const route = await routes.read(holding)
    const [quote, scanFrom] = await Promise.all([
      routes.quote(route, direction, amount),
      routes.head(),
    ])
    const nonce = bytesToHex(crypto.getRandomValues(new Uint8Array(32)))
    const salts = account.salts(nonce, holding.rail)
    const recipientCommitment = await routes.commitment(salts.recipient, account.address)
    const recovery = { salt: salts.recovery, account: account.recoveryAccount }
    const args = { direction, amount, from: account.address, nonce, recipientCommitment, recovery }
    const { target, withdrawal, ...rail } = routes.build(route, args, quote)
    const startTime = deps.now()
    const id = newWithdrawalLocalId(startTime)
    const record = {
      ...rail,
      id,
      holdingId: holding.id,
      direction,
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
    const request = { operationId, withdrawalLocalId: id, source, amount, target, withdrawal }
    try {
      // The burn's record holds its hash: the move reads it from there.
      await account.burn(request, async () => undefined)
    } catch (error) {
      // A burn whose record was dropped never went out; one kept settles through it.
      if (!(await deps.withdrawals.get(id))) {
        await deps.moves.apply(id, { type: "dropped", at: deps.now() })
      }
      throw error
    }
    return (await deps.moves.apply(id, { type: "burnMined" })) ?? built
  }

  const recoverable = (record: Pick<MoveRecord, "rail" | "phase">) =>
    BEFORE_RELEASE.has(record.phase) &&
    ports.rails.some((bound) =>
      bound(({ routes }) => routes.rail === record.rail && routes.recover !== undefined),
    )

  return {
    list: () =>
      ports.rails.flatMap((bound) => bound(({ holdings }): RouteHolding[] => [...holdings])),
    balance: (holdingId) =>
      withHolding(ports, holdingId, async (routes, holding) => {
        const [route, held, base] = await Promise.all([
          routes.read(holding),
          account.balance(holding.held),
          account.balance(holding.base),
        ])
        return { held, value: await routes.assetsOf(route, held), base }
      }),
    quote: (holdingId, direction, amount) =>
      withHolding(ports, holdingId, async (routes, holding) =>
        routes.quote(await routes.read(holding), direction, amount),
      ),
    add: (holdingId, amount, operationId) =>
      withHolding(ports, holdingId, (routes, holding) =>
        move(routes, holding, "in", amount, operationId),
      ),
    withdraw: (holdingId, amount, operationId) =>
      withHolding(ports, holdingId, (routes, holding) =>
        move(routes, holding, "out", amount, operationId),
      ),
    recoverable,
    async recover(moveId, to) {
      const record = await deps.moves.get(moveId)
      if (!record) throw new WalletError("invariant", `no move ${moveId}`)
      const txHash = await withHolding(ports, record.holdingId, async (routes, holding) => {
        if (!routes.recover || !onRail(record, routes.rail) || !BEFORE_RELEASE.has(record.phase)) {
          throw new WalletError("move.noRecovery", `${moveId}: ${record.rail}, ${record.phase}`)
        }
        const salts = account.salts(record.nonce, record.rail)
        const keys = { salt: salts.recovery, account: account.recoveryAccount, ...account.recovery }
        const call = await routes.recover(await routes.read(holding), record, keys, to)
        return account.recovery.send(call)
      })
      // A settle pass may have read the same recovery from L1 first; the transition keeps one.
      await deps.moves.apply(moveId, { type: "recovered", txHash, to, at: deps.now() })
      return txHash
    },
  }
}

/** The account's moves, built once the ports are bound and rebuilt when they change. */
export function openMoves(deps: MovesDeps & { ports: Service<MovePorts> }): Service<Moves> {
  return service("moves", { from: [deps.ports], retry: "manual" }, async ([ports]) =>
    movesOf(deps, ports),
  )
}
