// A position is a private balance on its own bridge, beside Main's. The pinned deployment's
// `position` features say which exist and bind their bridges; its one `multi_step` feature supplies
// the executor and adapters a vault move routes through. The profile picks which positions to show.

import { isWellFormedNonZeroL1Address } from "./address.js"
import { featureBridge } from "./deployment.js"
import type { OxideBridge, OxideDeployment, OxideFeature } from "./deployment.js"

/** The Etherplan project of oxide's position features. */
export const POSITION_PROJECT = "position"

/** The roles a position feature binds its bridges in: Main's bridge, and the position's own. */
export const POSITION_ROLES = { main: "main", position: "position" } as const

/** `vault`: an ERC-4626 vault, whose shares its bridge holds. `token`: a plain token. */
export const POSITION_KINDS = ["vault", "token"] as const
export type PositionKind = (typeof POSITION_KINDS)[number]

/** How a move turns Main's token into the position bridge's asset and back. */
export const POSITION_CONVERSIONS = ["None", "DaiUsds", "Psm", "UniswapV3"] as const
export type PositionConversion = (typeof POSITION_CONVERSIONS)[number]

/** The Etherplan project of oxide's shared `MultiStepExecutor` feature. */
export const MULTI_STEP_PROJECT = "multi_step"

/** The adapters every vault move routes through: the vault step and the portal deposit. */
export const VAULT_MOVE_ADAPTERS = ["erc4626", "portalDeposit"] as const

/** A feature's adapters by kind, each from its `<kind>Adapter` contract. */
export type MultiStepAdapters = Readonly<Record<string, string>> &
  Readonly<Record<(typeof VAULT_MOVE_ADAPTERS)[number], string>>

/** The executor every vault move of the deployment routes through, and its adapters. */
export interface MultiStepFeature {
  id: string
  multiStepExecutor: string
  adapters: MultiStepAdapters
}

const ADAPTER_CONTRACT = /^(.+)Adapter$/

/** One position the deployment lists, with the bridges it moves between. */
export interface PositionFeature {
  /** `fea-<kind>-<tag>`. */
  id: string
  kind: PositionKind
  conversion: PositionConversion
  main: OxideBridge
  /** Its `underlying` is the vault for kind `vault`, the token for kind `token`. */
  position: OxideBridge
  /** A Chainlink-shaped USD feed for the position's asset, which bounds a swap's `minOut`. */
  priceFeed?: string
  /** A swap's pool hops to the asset, `<fee>(:<token>:<fee>)*`, read by its conversion. */
  path?: string
  /** Direct pools to other tokens, `<token>:<fee>(,<token>:<fee>)*`, which a send swaps through. */
  pairs?: string
}

export type PositionFeatureProblem =
  | "unknown-kind"
  | "missing-role"
  | "unknown-bridge"
  | "unusable-address"
  | "unknown-conversion"
  | "duplicate-feature"
  | "missing-executor"
  | "unusable-variable"

/** A feature left out, and why. `detail` names the role, contract or value at fault. */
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

export interface MultiStepFeatures {
  executor: MultiStepFeature | undefined
  rejected: readonly RejectedPositionFeature[]
}

const KIND_OF_ID = /^fea-([a-z0-9]+)-./
const SWAP_PATH = /^\d+(:0x[0-9a-fA-F]{40}:\d+)*$/
const PAIRS = /^0x[0-9a-fA-F]{40}:\d+(,0x[0-9a-fA-F]{40}:\d+)*$/

type Problem = Omit<RejectedPositionFeature, "id">

const isMember = <T extends string>(values: readonly T[], value: unknown): value is T =>
  (values as readonly unknown[]).includes(value)

const featuresOf = (deployment: OxideDeployment, project: string): OxideFeature[] =>
  (deployment.features ?? []).filter((feature) => feature.project === project)

function readMultiStep(feature: OxideFeature): MultiStepFeature | Problem {
  const { multiStepExecutor } = feature.contracts
  if (!isWellFormedNonZeroL1Address(multiStepExecutor)) {
    return { problem: "unusable-address", detail: "multiStepExecutor" }
  }
  const adapters: Record<string, string> = {}
  for (const [name, address] of Object.entries(feature.contracts)) {
    const kind = ADAPTER_CONTRACT.exec(name)?.[1]
    if (kind === undefined) continue
    if (!isWellFormedNonZeroL1Address(address)) return { problem: "unusable-address", detail: name }
    adapters[kind] = address
  }
  const missing = VAULT_MOVE_ADAPTERS.find((kind) => adapters[kind] === undefined)
  if (missing) return { problem: "unusable-address", detail: `${missing}Adapter` }
  return { id: feature.id, multiStepExecutor, adapters: adapters as MultiStepAdapters }
}

/**
 * The deployment's `multi_step` feature. Two of them reject both: a move must not guess which
 * executor its route runs on.
 */
export function multiStepFeature(deployment: OxideDeployment): MultiStepFeatures {
  const features = featuresOf(deployment, MULTI_STEP_PROJECT)
  if (features.length > 1) {
    const ids = features.map((feature) => feature.id)
    return {
      executor: undefined,
      rejected: ids.map((id) => ({
        id,
        problem: "duplicate-feature",
        detail: ids.join(", "),
      })),
    }
  }
  const [feature] = features
  if (!feature) return { executor: undefined, rejected: [] }
  const read = readMultiStep(feature)
  return "problem" in read
    ? { executor: undefined, rejected: [{ id: feature.id, ...read }] }
    : { executor: read, rejected: [] }
}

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
  hasExecutor: boolean,
): PositionFeature | Problem {
  const kind = KIND_OF_ID.exec(feature.id)?.[1]
  if (!isMember(POSITION_KINDS, kind)) return { problem: "unknown-kind", detail: feature.id }
  const main = roleBridge(deployment, feature, POSITION_ROLES.main)
  if ("problem" in main) return main
  const position = roleBridge(deployment, feature, POSITION_ROLES.position)
  if ("problem" in position) return position
  const conversion = feature.variables.conversion
  if (!isMember(POSITION_CONVERSIONS, conversion)) {
    return { problem: "unknown-conversion", detail: String(conversion) }
  }
  if (kind === "vault" && !hasExecutor) {
    return { problem: "missing-executor", detail: MULTI_STEP_PROJECT }
  }
  const { priceFeed, path, pairs } = feature.variables
  if (priceFeed !== undefined && !isWellFormedNonZeroL1Address(priceFeed)) {
    return { problem: "unusable-address", detail: "priceFeed" }
  }
  if (path !== undefined && !(typeof path === "string" && SWAP_PATH.test(path))) {
    return { problem: "unusable-variable", detail: `path ${String(path)}` }
  }
  if (pairs !== undefined && !(typeof pairs === "string" && PAIRS.test(pairs))) {
    return { problem: "unusable-variable", detail: `pairs ${String(pairs)}` }
  }
  return {
    id: feature.id,
    kind,
    conversion,
    main,
    position,
    ...(priceFeed === undefined ? {} : { priceFeed }),
    ...(path === undefined ? {} : { path }),
    ...(pairs === undefined ? {} : { pairs }),
  }
}

/**
 * Every position feature of `deployment`. A malformed one is rejected with its reason and never
 * fails the others: a position serves only its own bridges. A vault position needs the
 * deployment's usable `multi_step` feature.
 */
export function positionFeatures(deployment: OxideDeployment): PositionFeatures {
  const hasExecutor = multiStepFeature(deployment).executor !== undefined
  const positions: PositionFeature[] = []
  const rejected: RejectedPositionFeature[] = []
  for (const feature of featuresOf(deployment, POSITION_PROJECT)) {
    const read = readPosition(deployment, feature, hasExecutor)
    if ("problem" in read) rejected.push({ id: feature.id, ...read })
    else positions.push(read)
  }
  return { positions, rejected }
}
