// A position is a private balance on its own bridge, beside Main's. The pinned deployment's
// `position` features say which exist and supply every address; the profile picks which to show.

import { isWellFormedNonZeroL1Address } from "./address.js"
import { featureBridge } from "./deployment.js"
import type { OxideBridge, OxideDeployment, OxideFeature } from "./deployment.js"

/** The Etherplan project of oxide's position features. */
export const POSITION_PROJECT = "position"

/** The roles a position feature binds its bridges in: Main's DAI bridge, and the position's own. */
export const POSITION_ROLES = { main: "main", position: "position" } as const

/** `vault`: an ERC-4626 vault, whose shares its bridge holds. `token`: a plain token. */
export const POSITION_KINDS = ["vault", "token"] as const
export type PositionKind = (typeof POSITION_KINDS)[number]

/** How the escrow turns DAI into the position bridge's asset and back. */
export const POSITION_CONVERSIONS = ["None", "DaiUsds", "Psm", "UniswapV3"] as const
export type PositionConversion = (typeof POSITION_CONVERSIONS)[number]

/** One position the deployment lists, with the bridges it moves between. */
export interface PositionFeature {
  /** `fea-<kind>-<tag>`. */
  id: string
  kind: PositionKind
  conversion: PositionConversion
  main: OxideBridge
  /** Its `underlying` is the vault for kind `vault`, the token for kind `token`. */
  position: OxideBridge
  positionEscrowFactory: string
}

export type PositionFeatureProblem =
  | "unknown-kind"
  | "missing-role"
  | "unknown-bridge"
  | "unusable-address"
  | "unknown-conversion"

/** A position feature left out, and why. `detail` names the role, contract or value at fault. */
export interface RejectedPositionFeature {
  id: string
  problem: PositionFeatureProblem
  detail: string
}

export interface PositionFeatures {
  /** Manifest order. */
  positions: readonly PositionFeature[]
  rejected: readonly RejectedPositionFeature[]
}

const KIND_OF_ID = /^fea-([a-z0-9]+)-./

type Problem = Omit<RejectedPositionFeature, "id">

const isMember = <T extends string>(values: readonly T[], value: unknown): value is T =>
  (values as readonly unknown[]).includes(value)

function roleBridge(
  deployment: OxideDeployment,
  feature: OxideFeature,
  role: string,
): OxideBridge | Problem {
  const id = feature.bridges[role]
  if (id === undefined) return { problem: "missing-role", detail: role }
  return (
    featureBridge(deployment, feature, role) ?? {
      problem: "unknown-bridge",
      detail: `${role} ${id}`,
    }
  )
}

function readPosition(
  deployment: OxideDeployment,
  feature: OxideFeature,
): PositionFeature | Problem {
  const kind = KIND_OF_ID.exec(feature.id)?.[1]
  if (!isMember(POSITION_KINDS, kind)) return { problem: "unknown-kind", detail: feature.id }
  const main = roleBridge(deployment, feature, POSITION_ROLES.main)
  if ("problem" in main) return main
  const position = roleBridge(deployment, feature, POSITION_ROLES.position)
  if ("problem" in position) return position
  const positionEscrowFactory = feature.contracts.positionEscrowFactory
  if (!isWellFormedNonZeroL1Address(positionEscrowFactory)) {
    return { problem: "unusable-address", detail: "positionEscrowFactory" }
  }
  const conversion = feature.variables.conversion
  if (!isMember(POSITION_CONVERSIONS, conversion)) {
    return { problem: "unknown-conversion", detail: String(conversion) }
  }
  return { id: feature.id, kind, conversion, main, position, positionEscrowFactory }
}

/**
 * Every position feature of `deployment`. A malformed one is rejected with its reason and never
 * fails the others: a position serves only its own bridges.
 */
export function positionFeatures(deployment: OxideDeployment): PositionFeatures {
  const positions: PositionFeature[] = []
  const rejected: RejectedPositionFeature[] = []
  for (const feature of deployment.features ?? []) {
    if (feature.project !== POSITION_PROJECT) continue
    const read = readPosition(deployment, feature)
    if ("problem" in read) rejected.push({ id: feature.id, ...read })
    else positions.push(read)
  }
  return { positions, rejected }
}
