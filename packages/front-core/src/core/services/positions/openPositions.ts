import type { OxideBridge, OxideDeployment } from "@obsidion/core/oxide"
import { WalletError } from "../../../engine/errors"
import { positionCatalog } from "../../../engine/positions"
import type { PositionListing } from "../../../engine/positions"
import type { Resource } from "../../../engine/resource"
import type { Task } from "../../../engine/runtime"
import { listPositions, readyPosition } from "./listPositions"
import { buildPositionMove, runPositionMove } from "./positionMoveFlows"
import type { PositionsDeps } from "./positionMoveFlows"
import { positionsTasks } from "./settlePositionMoves"
import type { Positions } from "./types"

export interface OpenPositionsDeps extends Omit<PositionsDeps, "listed"> {
  /** The settle task runs while it is ready. */
  wallet: Resource<unknown>
  /** The profile's `positions`. */
  listings: readonly PositionListing[]
  deployment: OxideDeployment
  pinned: Pick<OxideBridge, "portal">
}

export interface PositionsService extends Positions {
  /** The tasks a session's runtime starts. */
  readonly tasks: Task[]
}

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

/** The account's positions, as the profile lists them. */
export function openPositions(open: OpenPositionsDeps): PositionsService {
  const { listings, deployment, pinned, wallet, ...rest } = open
  const listed = listPositions(positionCatalog(deployment, pinned, listings), rest.conversions)
  const deps: PositionsDeps = { ...rest, listed }
  const { routes, account, conversions } = deps
  const route = (featureId: string) => routes.read(readyPosition(listed, featureId), conversions)
  return {
    list: () => listed.map((l) => l.summary),
    async balance(featureId) {
      const position = readyPosition(listed, featureId)
      const read = await routes.read(position, conversions)
      const [shares, main] = await Promise.all([
        account.balance(position.position),
        account.balance(position.main),
      ])
      return {
        featureId,
        vault: read.deployment.vault.address,
        asset: read.deployment.vault.asset,
        shares,
        assets: await routes.assetsOf(read, shares),
        main,
      }
    },
    quote: async (featureId, direction, amount, options) =>
      routes.quote(await route(featureId), direction, amount, options),
    add: async (featureId, assets) =>
      runPositionMove(deps, await buildPositionMove(deps, featureId, "in", assets)),
    withdraw: async (featureId, shares) =>
      runPositionMove(deps, await buildPositionMove(deps, featureId, "out", shares)),
    recover: (featureId, id) => recoverPositionMove(deps, featureId, id),
    moves: deps.moves.list,
    withdrawals: deps.withdrawals.list,
    tasks: positionsTasks(deps, wallet),
  }
}
