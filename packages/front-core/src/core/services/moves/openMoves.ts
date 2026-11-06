import { WalletError } from "../../../engine/errors"
import { catalogHoldings, selectHoldings } from "../../../engine/holdings"
import type { HoldingCatalog } from "../../../engine/holdings"
import type { Resource } from "../../../engine/resource"
import { BOOT_WAIT_MS } from "../../../engine/milestones"
import type { Milestones } from "../../../engine/milestones"
import { task } from "../../../engine/runtime"
import type { Task } from "../../../engine/runtime"
import { memoryStore } from "../../../engine/store"
import type { ReadonlyStore, Store } from "../../../engine/store"
import { makeLimiter } from "../../../utils/makeLimiter"
import { listHoldings, readyHolding } from "../holdings/listHoldings"
import { readHoldingFigure } from "../holdings/holdingFigures"
import type { HoldingFigures, HoldingYields } from "../holdings/holdingFigures"
import {
  planHoldingMove,
  quoteHoldingSend,
  canRecoverMove,
  recoverMove,
  routesOf,
  runMove,
  runHoldingSend,
} from "./moveFlows"
import type { MovesDeps } from "./moveFlows"
import { MOVES_SETTLE_EVERY_MS, movesPasses, movesReplayTask, somePort } from "./settleMoves"
import type { MovesPasses } from "./settleMoves"
import type { Moves } from "./types"

export interface OpenMovesDeps extends Omit<MovesDeps, "listed"> {
  /** The deployment's holdings joined with the profile's. */
  catalog: HoldingCatalog
  /** Reads each yield holding's rate; without it none has one. */
  yields?: HoldingYields
  /** Where the figures task writes; a session keeps one across rebuilds of the service. */
  figures?: Store<HoldingFigures>
}

export interface MovesService extends Moves, MovesPasses {
  /** Each ready holding's price and rate, by feature id; the figures task writes it. */
  readonly figures: ReadonlyStore<HoldingFigures>
  /** Reads every ready holding's figure; one that fails keeps its last. */
  readFigures(signal?: AbortSignal): Promise<void>
}

export const HOLDINGS_FIGURES_EVERY_MS = 60_000
/** Holdings whose figures one pass reads at once: a few RPC calls each, never one burst. */
const FIGURES_AT_ONCE = 3
const BACKOFF = { baseMs: 5_000, maxMs: 60 * 60_000 }

/**
 * The account's holdings, as the profile lists them, then the unlisted ones as exit-only. Every
 * catalog holding is served, so an open move of one the list leaves out still settles; `list`
 * shows one line per token.
 */
export function openMoves(open: OpenMovesDeps): MovesService {
  const { catalog, yields, figures: kept, ...rest } = open
  const every = catalogHoldings(catalog)
  const shown = new Set(selectHoldings(catalog, () => true).holdings.map((h) => h.featureId))
  const listed = listHoldings(
    { ...catalog, listed: every },
    rest.adapters,
    (rail) => !!rest.routesFor(rail),
  )
  const deps: MovesDeps = { ...rest, listed }
  const { account, adapters } = deps
  const now = deps.now ?? Date.now
  const route = (featureId: string) => {
    const holding = readyHolding(listed, featureId)
    return routesOf(deps, holding).read(holding, adapters)
  }
  const figures = kept ?? memoryStore<HoldingFigures>({})
  const readFigures = async (signal?: AbortSignal) => {
    const ready = listed.flatMap((l) => (l.holding ? [l.holding] : []))
    if (ready.length === 0) return
    const head = await somePort(deps).head()
    const limit = makeLimiter(FIGURES_AT_ONCE)
    const read = await Promise.allSettled(
      ready.map((holding) =>
        limit(async () => {
          const routes = routesOf(deps, holding)
          const at = await routes.read(holding, adapters)
          const figure = await readHoldingFigure(routes, yields, holding, at, now(), head)
          return [holding.featureId, figure] as const
        }),
      ),
    )
    if (signal?.aborted) return
    const fresh = read.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []))
    figures.set({ ...figures.get(), ...Object.fromEntries(fresh) })
    const failed = read.find((r) => r.status === "rejected")
    if (failed) throw failed.reason
  }
  const passes = movesPasses(deps)
  const superseded = (featureId: string) =>
    !shown.has(featureId) && every.some((h) => h.featureId === featureId)
  return {
    list: () => listed.flatMap((l) => (superseded(l.summary.featureId) ? [] : [l.summary])),
    async balance(featureId) {
      const holding = readyHolding(listed, featureId)
      const routes = routesOf(deps, holding)
      const read = await routes.read(holding, adapters)
      const [amount, base] = await Promise.all([
        account.balance(holding.held),
        account.balance(holding.base),
      ])
      return {
        featureId,
        kind: holding.kind,
        token: read.deployment.held.token,
        asset: read.deployment.held.asset,
        amount,
        value: await routes.assetsOf(read, amount),
        base,
      }
    },
    quote: async (featureId, direction, amount, options) =>
      routesOf(deps, readyHolding(listed, featureId)).quote(
        await route(featureId),
        direction,
        amount,
        options,
      ),
    async add(featureId, amount) {
      if (readyHolding(listed, featureId).exitOnly) {
        throw new WalletError("holding.exitOnly", featureId)
      }
      return runMove(deps, await planHoldingMove(deps, featureId, "in", amount))
    },
    withdraw: async (featureId, amount) =>
      runMove(deps, await planHoldingMove(deps, featureId, "out", amount)),
    quoteSend: (featureId, order) => quoteHoldingSend(deps, featureId, order),
    send: (featureId, order) => runHoldingSend(deps, featureId, order),
    recoverable: (move) => canRecoverMove(deps, move),
    recover: (featureId, id, to) => passes.exclusive(() => recoverMove(deps, featureId, id, to)),
    records: deps.moves.list,
    withdrawals: deps.withdrawals.list,
    figures: figures.readonly,
    ...passes,
    readFigures,
  }
}

/**
 * The replay, settle and figures tasks over a session's service, which a resource builds once the
 * account is up; null where the deployment has no holding. They wait for the first balance, so
 * the service is not built while the session is still signing in.
 */
export function movesServiceTasks(
  service: Resource<Pick<MovesService, "settle" | "replay" | "readFigures"> | null>,
  milestones?: Pick<Milestones, "mark">,
): Task[] {
  return [
    movesReplayTask({ service }, ({ service, signal }) => service?.replay(signal), milestones),
    task("movesSettle", {
      needs: { service },
      after: { firstBalance: BOOT_WAIT_MS },
      every: MOVES_SETTLE_EVERY_MS,
      backoff: BACKOFF,
      run: async ({ service, signal }) => service?.settle(signal),
    }),
    task("holdingsFigures", {
      needs: { service },
      after: { firstBalance: BOOT_WAIT_MS },
      every: HOLDINGS_FIGURES_EVERY_MS,
      backoff: BACKOFF,
      run: async ({ service, signal }) => service?.readFigures(signal),
    }),
  ]
}
