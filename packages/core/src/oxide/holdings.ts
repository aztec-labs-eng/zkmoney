// A holding is a private balance on its own bridge, beside its base's. The pinned deployment's
// `position` features say which exist and bind their bridges; its one `multi_step` feature supplies
// the executor and adapters a move routes through. A `sky` feature is the holding of the Sky escrow
// rail, which moves out only. The profile picks which holdings to show.

import { isWellFormedNonZeroL1Address } from "./address.js"
import { featureBridge } from "./deployment.js"
import type { OxideBridge, OxideDeployment, OxideFeature } from "./deployment.js"

/** The Etherplan project of oxide's holding features. */
export const HOLDING_PROJECT = "position"

/** The roles a holding feature binds its bridges in: its base's, and its own. */
export const HOLDING_ROLES = { base: "main", held: "position" } as const

/**
 * `yield`: worth its base, which it only accrues, on its `terms`. `spot`: the asset itself, priced
 * by its feed.
 */
export const HOLDING_KINDS = ["yield", "spot"] as const
export type HoldingKind = (typeof HOLDING_KINDS)[number]

/** How a yield holding's token takes and returns its base's asset. */
export const TERMS_KINDS = ["erc4626"] as const
export type TermsKind = (typeof TERMS_KINDS)[number]

/** How a move turns the base's token into the held bridge's asset and back. */
export const CONVERSION_KINDS = ["None", "DaiUsds", "Psm", "UniswapV3"] as const
export type ConversionKind = (typeof CONVERSION_KINDS)[number]

/** What runs a holding's moves on L1: the deployment's executor, or a per-move Sky escrow. */
export const MOVE_RAILS = ["executor", "skyEscrow"] as const
export type MoveRail = (typeof MOVE_RAILS)[number]

/** The Etherplan project of oxide's shared `MultiStepExecutor` feature. */
export const MULTI_STEP_PROJECT = "multi_step"

/** The Etherplan project of oxide's Sky escrow feature: sUSDS reached through a per-move escrow. */
export const SKY_ESCROW_PROJECT = "sky"

/** The roles a Sky escrow feature binds its bridges in: the DAI bridge, and the sUSDS bridge. */
export const SKY_ESCROW_ROLES = { base: "dai", held: "sUsds" } as const

/** A holding's Sky escrow rail: the factory that runs each move's escrow, and the executor that redeems a move out's shares. */
export interface SkyEscrow {
  factory: string
  withdrawalExecutor: string
}

/** The adapters every move routes through: the ERC-4626 terms and the portal deposit. */
export const MOVE_ADAPTERS = ["erc4626", "portalDeposit"] as const

/** A feature's adapters by kind, each from its `<kind>Adapter` contract. */
export type MultiStepAdapters = Readonly<Record<string, string>> &
  Readonly<Record<(typeof MOVE_ADAPTERS)[number], string>>

/** The executor every move of the deployment routes through, and its adapters. */
export interface MultiStepFeature {
  id: string
  multiStepExecutor: string
  adapters: MultiStepAdapters
}

interface HoldingFeatureBase {
  /** `fea-<segment>-<tag>`: `vault` for a yield holding, `token` for a spot one, `sky` for the escrow's. */
  id: string
  conversion: ConversionKind
  /** The bridge moves go to and from. */
  base: OxideBridge
  /** Its `underlying` is the token the holding holds. */
  held: OxideBridge
  rail: MoveRail
}

export interface YieldFeature extends HoldingFeatureBase {
  kind: "yield"
  terms: TermsKind
  /** Set on the `skyEscrow` rail. */
  escrow?: SkyEscrow
}

/** The pools a spot holding swaps through. */
export interface SpotPair {
  /** Pool hops to the asset, `<fee>(:<token>:<fee>)*`, read by its conversion. */
  path?: string
  /** Direct pools to other tokens, `<token>:<fee>(,<token>:<fee>)*`, which a send swaps through. */
  direct?: string
}

export interface SpotFeature extends HoldingFeatureBase {
  kind: "spot"
  /** A Chainlink-shaped USD feed for the asset, which bounds a swap's `minOut`. */
  feed?: string
  pair: SpotPair
}

/** One holding the deployment lists, with the bridges it moves between. */
export type HoldingFeature = YieldFeature | SpotFeature

export type HoldingFeatureProblem =
  | "unknown-kind"
  | "missing-role"
  | "unknown-bridge"
  | "unusable-address"
  | "unknown-conversion"
  | "duplicate-feature"
  | "missing-executor"
  | "unusable-variable"

/** A feature left out, and why. `detail` names the role, contract or value at fault. */
export interface RejectedHoldingFeature {
  id: string
  problem: HoldingFeatureProblem
  detail: string
}

export interface HoldingFeatures {
  /** Manifest order. */
  holdings: readonly HoldingFeature[]
  rejected: readonly RejectedHoldingFeature[]
}

export interface MultiStepFeatures {
  executor: MultiStepFeature | undefined
  rejected: readonly RejectedHoldingFeature[]
}

const ADAPTER_CONTRACT = /^(.+)Adapter$/

const SEGMENT_OF_ID = /^fea-([a-z0-9]+)-./

/** Each id segment's holding: oxide's feature ids name deployments, not products. */
const OF_SEGMENT: ReadonlyMap<string, { kind: "yield"; terms: TermsKind } | { kind: "spot" }> =
  new Map([
    ["vault", { kind: "yield", terms: "erc4626" }],
    ["token", { kind: "spot" }],
  ])

/** The key a deployment names a `kind` holding tagged `tag` by, before its label. */
export const holdingFeatureKey = (kind: HoldingKind, tag: string): string =>
  `${kind === "yield" ? "vault" : "token"}-${tag}`

/** The feature id a deployment labelled `label` names a `kind` holding tagged `tag` by. */
export const holdingFeatureId = (kind: HoldingKind, tag: string, label: string): string =>
  `fea-${holdingFeatureKey(kind, tag)}-${label}`

const SWAP_PATH = /^\d+(:0x[0-9a-fA-F]{40}:\d+)*$/
const PAIRS = /^0x[0-9a-fA-F]{40}:\d+(,0x[0-9a-fA-F]{40}:\d+)*$/

type Problem = Omit<RejectedHoldingFeature, "id">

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
  const missing = MOVE_ADAPTERS.find((kind) => adapters[kind] === undefined)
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

function readHolding(
  deployment: OxideDeployment,
  feature: OxideFeature,
  hasExecutor: boolean,
): HoldingFeature | Problem {
  const of = OF_SEGMENT.get(SEGMENT_OF_ID.exec(feature.id)?.[1] ?? "")
  if (!of) return { problem: "unknown-kind", detail: feature.id }
  const base = roleBridge(deployment, feature, HOLDING_ROLES.base)
  if ("problem" in base) return base
  const held = roleBridge(deployment, feature, HOLDING_ROLES.held)
  if ("problem" in held) return held
  const conversion = feature.variables.conversion
  if (!isMember(CONVERSION_KINDS, conversion)) {
    return { problem: "unknown-conversion", detail: String(conversion) }
  }
  if (of.kind === "yield" && !hasExecutor) {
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
  const common = { id: feature.id, conversion, base, held, rail: "executor" as const }
  if (of.kind === "yield") return { ...common, ...of }
  return {
    ...common,
    kind: "spot",
    ...(priceFeed === undefined ? {} : { feed: priceFeed }),
    pair: {
      ...(path === undefined ? {} : { path }),
      ...(pairs === undefined ? {} : { direct: pairs }),
    },
  }
}

/** The Sky escrow's holding: sUSDS on its bridge, moved out through the factory's escrows. */
function readSkyEscrow(deployment: OxideDeployment, feature: OxideFeature): YieldFeature | Problem {
  const base = roleBridge(deployment, feature, SKY_ESCROW_ROLES.base)
  if ("problem" in base) return base
  const held = roleBridge(deployment, feature, SKY_ESCROW_ROLES.held)
  if ("problem" in held) return held
  const { skyEscrowFactory: factory, skyWithdrawalExecutor: withdrawalExecutor } = feature.contracts
  if (!isWellFormedNonZeroL1Address(factory)) {
    return { problem: "unusable-address", detail: "skyEscrowFactory" }
  }
  if (!isWellFormedNonZeroL1Address(withdrawalExecutor)) {
    return { problem: "unusable-address", detail: "skyWithdrawalExecutor" }
  }
  return {
    id: feature.id,
    kind: "yield",
    terms: "erc4626",
    conversion: "DaiUsds",
    base,
    held,
    rail: "skyEscrow",
    escrow: { factory, withdrawalExecutor },
  }
}

/**
 * Every holding feature of `deployment`: the `position` features, then the `sky` ones. A malformed
 * one is rejected with its reason and never fails the others: a holding serves only its own
 * bridges. A yield holding on the executor needs the deployment's usable `multi_step` feature.
 */
export function holdingFeatures(deployment: OxideDeployment): HoldingFeatures {
  const hasExecutor = multiStepFeature(deployment).executor !== undefined
  const holdings: HoldingFeature[] = []
  const rejected: RejectedHoldingFeature[] = []
  const take = (feature: OxideFeature, read: HoldingFeature | Problem) => {
    if ("problem" in read) rejected.push({ id: feature.id, ...read })
    else holdings.push(read)
  }
  for (const feature of featuresOf(deployment, HOLDING_PROJECT)) {
    take(feature, readHolding(deployment, feature, hasExecutor))
  }
  for (const feature of featuresOf(deployment, SKY_ESCROW_PROJECT)) {
    take(feature, readSkyEscrow(deployment, feature))
  }
  return { holdings, rejected }
}
