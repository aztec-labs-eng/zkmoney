import type { OxideBridge, OxideDeployment } from "@obsidion/core/oxide"
import { WalletError } from "../../../engine/errors"
import { positionCatalog } from "../../../engine/positions"
import type { PositionListing } from "../../../engine/positions"
import type { Resource } from "../../../engine/resource"
import { BOOT_WAIT_MS } from "../../../engine/milestones"
import type { Milestones } from "../../../engine/milestones"
import { task } from "../../../engine/runtime"
import type { Task } from "../../../engine/runtime"
import { memoryStore } from "../../../engine/store"
import type { ReadonlyStore, Store } from "../../../engine/store"
import { listPositions, readyPosition } from "./listPositions"
import { readPositionFigure } from "./positionFigures"
import type { PositionFigures, PositionYields } from "./positionFigures"
import {
  buildPositionMove,
  quotePositionSend,
  runPositionMove,
  runPositionSend,
} from "./positionMoveFlows"
import type { PositionsDeps } from "./positionMoveFlows"
import {
  POSITIONS_SETTLE_EVERY_MS,
  positionsPasses,
  positionsReplayTask,
  positionsTasks,
} from "./settlePositionMoves"
import type { PositionsPasses, PositionsTaskNeeds } from "./settlePositionMoves"
import type { Positions } from "./types"

export interface OpenPositionsDeps extends Omit<PositionsDeps, "listed">, PositionsTaskNeeds {
  /** The profile's `positions`. */
  listings: readonly PositionListing[]
  deployment: OxideDeployment
  pinned: Pick<OxideBridge, "portal">
  /** Reads each position's rate; without it no position has one. */
  yields?: PositionYields
  /** Where the figures task writes; a session keeps one across rebuilds of the service. */
  figures?: Store<PositionFigures>
}

export interface PositionsService extends Positions, PositionsPasses {
  /** The tasks a session's runtime starts. */
  readonly tasks: Task[]
  /** Each ready position's share price and rate, by feature id; the figures task writes it. */
  readonly figures: ReadonlyStore<PositionFigures>
  /** Reads every ready position's figure; one that fails keeps its last. */
  readFigures(signal?: AbortSignal): Promise<void>
}

export const POSITIONS_FIGURES_EVERY_MS = 60_000
const BACKOFF = { baseMs: 5_000, maxMs: 60 * 60_000 }

/** The client for `MultiStepExecutor.recover` is not in oxide. */
async function recoverPositionMove(
  deps: PositionsDeps,
  featureId: string,
  id: string,
): Promise<never> {
  readyPosition(deps.listed, featureId)
  const move = await deps.moves.get(id)
  if (move?.featureId !== featureId) {
    throw new WalletError("position.moveUnknown", `${featureId} ${id}`)
  }
  throw new WalletError("position.recoveryUnavailable", id)
}

/** The account's positions, as the profile lists them, then the unlisted ones as exit-only. */
export function openPositions(open: OpenPositionsDeps): PositionsService {
  const { listings, deployment, pinned, wallet, milestones, yields, figures: kept, ...rest } = open
  const catalog = positionCatalog(deployment, pinned, listings)
  const shown = new Set(catalog.listed.map((p) => p.featureId))
  const unlisted = catalog.all
    .filter((p) => !shown.has(p.featureId))
    .map((p) => ({ ...p, exitOnly: true }))
  const listed = listPositions(
    { ...catalog, listed: [...catalog.listed, ...unlisted] },
    rest.conversions,
  )
  const deps: PositionsDeps = { ...rest, listed }
  const { routes, account, conversions } = deps
  const now = deps.now ?? Date.now
  const route = (featureId: string) => routes.read(readyPosition(listed, featureId), conversions)
  const figures = kept ?? memoryStore<PositionFigures>({})
  const readFigures = async (signal?: AbortSignal) => {
    const ready = listed.flatMap((l) => (l.position ? [l.position] : []))
    const read = await Promise.allSettled(
      ready.map(async (position) => {
        const at = await routes.read(position, conversions)
        return [position.featureId, await readPositionFigure(routes, yields, position, at, now())]
      }),
    )
    if (signal?.aborted) return
    const fresh = read.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []))
    figures.set({ ...figures.get(), ...Object.fromEntries(fresh) })
    const failed = read.find((r) => r.status === "rejected")
    if (failed) throw failed.reason
  }
  const passes = positionsPasses(deps)
  const service: Omit<PositionsService, "tasks"> = {
    list: () => listed.map((l) => l.summary),
    async balance(featureId) {
      const position = readyPosition(listed, featureId)
      const read = await routes.read(position, conversions)
      const [amount, main] = await Promise.all([
        account.balance(position.position),
        account.balance(position.main),
      ])
      return {
        featureId,
        kind: position.kind,
        token: read.deployment.vault.address,
        asset: read.deployment.vault.asset,
        amount,
        value: await routes.assetsOf(read, amount),
        main,
      }
    },
    quote: async (featureId, direction, amount, options) =>
      routes.quote(await route(featureId), direction, amount, options),
    async add(featureId, amount) {
      if (readyPosition(listed, featureId).exitOnly) {
        throw new WalletError("position.exitOnly", featureId)
      }
      return runPositionMove(deps, await buildPositionMove(deps, featureId, "in", amount))
    },
    withdraw: async (featureId, amount) =>
      runPositionMove(deps, await buildPositionMove(deps, featureId, "out", amount)),
    recover: (featureId, id) => recoverPositionMove(deps, featureId, id),
    quoteSend: (featureId, amount, to) => quotePositionSend(deps, featureId, amount, to),
    send: (featureId, amount, to) => runPositionSend(deps, featureId, amount, to),
    moves: deps.moves.list,
    withdrawals: deps.withdrawals.list,
    figures: figures.readonly,
    ...passes,
    readFigures,
  }
  return {
    ...service,
    tasks: [...positionsTasks(passes, { wallet, milestones }), figuresTask(wallet, readFigures)],
  }
}

const figuresTask = (needs: Resource<unknown>, read: (signal: AbortSignal) => Promise<void>) =>
  task("positionsFigures", {
    needs: { needs },
    every: POSITIONS_FIGURES_EVERY_MS,
    backoff: BACKOFF,
    run: ({ signal }) => read(signal),
  })

/**
 * The replay, settle and figures tasks over a session's service, which a resource builds once the
 * account is up; null where the deployment has no position. They wait for the first balance, so
 * the service is not built while the session is still signing in.
 */
export function positionsServiceTasks(
  service: Resource<Pick<PositionsService, "settle" | "replay" | "readFigures"> | null>,
  milestones?: Pick<Milestones, "mark">,
): Task[] {
  return [
    positionsReplayTask({ service }, ({ service, signal }) => service?.replay(signal), milestones),
    task("positionsSettle", {
      needs: { service },
      after: { firstBalance: BOOT_WAIT_MS },
      every: POSITIONS_SETTLE_EVERY_MS,
      backoff: BACKOFF,
      run: async ({ service, signal }) => service?.settle(signal),
    }),
    task("positionsFigures", {
      needs: { service },
      after: { firstBalance: BOOT_WAIT_MS },
      every: POSITIONS_FIGURES_EVERY_MS,
      backoff: BACKOFF,
      run: async ({ service, signal }) => service?.readFigures(signal),
    }),
  ]
}
