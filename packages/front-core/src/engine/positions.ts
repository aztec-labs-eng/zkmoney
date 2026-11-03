// The positions the wallet shows: the pinned deployment's position features joined with the
// profile's allowlist. The manifest says what exists; the profile says what shows, in what order.

import {
  featureBridge,
  multiStepFeature,
  positionFeatures,
  type MultiStepFeature,
  type OxideBridge,
  type OxideDeployment,
  type OxideFeature,
  type PositionConversion,
  type PositionFeature,
  type PositionFeatures,
  type RejectedPositionFeature,
  type PositionKind,
} from "@obsidion/core/oxide"
import type { Failure } from "@obsidion/core/errors"
import {
  SKY_PROJECT,
  SKY_ROLES,
  featureSkySavings,
  type SkySavings,
} from "../core/services/savings/savingsDeployment"
import type { BalanceRecords } from "./balances"
import { derived, type ReadonlyStore } from "./store"

/** One entry of the profile's `positions`. */
export interface PositionListing {
  featureId: string
  /** The ERC-4626 vault, or the token of a token position. */
  vault: string
  /** The position bridge's portal. */
  portal: string
  name: string
  curator?: string
  riskText: string
  exitOnly?: boolean
}

export type PositionDisplay = Pick<PositionListing, "name" | "curator" | "riskText">

interface PositionBase {
  featureId: string
  /** Main's bridge, the pinned one. */
  main: OxideBridge
  position: OxideBridge
  /** Absent on a held position the profile does not list. */
  display?: PositionDisplay
  /** Users can only move out. */
  exitOnly: boolean
}

/**
 * `sky` is Sky Savings, on its own feature with its own escrow factory; the others are `position`
 * features, whose vault moves route through the deployment's `multi_step` executor.
 */
export type Position =
  | (PositionBase & { kind: "sky"; sky: SkySavings })
  | (PositionBase & { kind: PositionKind; conversion: PositionConversion })

export interface PositionConfigError extends Failure {
  featureId: string
}

/** Every usable position of a deployment, and the profile's join with them. */
export interface PositionCatalog {
  /** Manifest order, listed or not. */
  all: readonly Position[]
  /** Profile order. */
  listed: readonly Position[]
  /** Listed entries left out. */
  errors: readonly PositionConfigError[]
  /** The deployment's one `multi_step` executor every vault move routes through. */
  executor: MultiStepFeature | undefined
}

export interface PositionsRegistry {
  /** The listed positions, then held ones the profile does not list. */
  positions: readonly Position[]
  errors: readonly PositionConfigError[]
  executor: MultiStepFeature | undefined
}

const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

function skyPosition(deployment: OxideDeployment, feature: OxideFeature): Position | undefined {
  const sky = featureSkySavings(deployment, feature)
  const main = featureBridge(deployment, feature, SKY_ROLES.main)
  const position = featureBridge(deployment, feature, SKY_ROLES.savings)
  if (!sky || !main || !position) return undefined
  const { id: featureId } = feature
  return {
    kind: "sky",
    featureId,
    main,
    position,
    sky,
    exitOnly: false,
  }
}

const featurePosition = ({ id, ...feature }: PositionFeature): Position => ({
  ...feature,
  featureId: id,
  exitOnly: false,
})

function readPositions(deployment: OxideDeployment, features: PositionFeatures): Position[] {
  const read = new Map(features.positions.map((p) => [p.id, p]))
  return (deployment.features ?? []).flatMap((feature) => {
    const listed = read.get(feature.id)
    const position =
      feature.project === SKY_PROJECT
        ? skyPosition(deployment, feature)
        : listed && featurePosition(listed)
    return position ? [position] : []
  })
}

const mainIs = (position: Position, pinned: Pick<OxideBridge, "portal">) =>
  sameAddress(position.main.portal, pinned.portal)

/**
 * The positions of `deployment` whose Main is `pinned`, in manifest order. A malformed feature is
 * left out, never failing the others.
 */
export function deploymentPositions(
  deployment: OxideDeployment,
  pinned: Pick<OxideBridge, "portal">,
): Position[] {
  return readPositions(deployment, positionFeatures(deployment)).filter((p) => mainIs(p, pinned))
}

const describe = ({ problem, detail }: Omit<RejectedPositionFeature, "id">) =>
  `${problem} ${detail}`

/** Why a listed entry has no position: its feature's rejection, or a Main other than `pinned`. */
function whyUnlisted(
  featureId: string,
  rejected: readonly RejectedPositionFeature[],
  read: readonly Position[],
  pinned: Pick<OxideBridge, "portal">,
): string | undefined {
  const why = rejected.find((r) => r.id === featureId)
  if (why) return describe(why)
  const elsewhere = read.find((p) => p.featureId === featureId)
  return elsewhere && `main ${elsewhere.main.portal}, pinned ${pinned.portal}`
}

function mismatch(listing: PositionListing, position: Position): string | undefined {
  if (!sameAddress(listing.vault, position.position.underlying))
    return `vault ${listing.vault}, feature ${position.position.underlying}`
  if (!sameAddress(listing.portal, position.position.portal))
    return `portal ${listing.portal}, feature ${position.position.portal}`
  return undefined
}

/** `listings` joined with the positions of `deployment`. */
export function positionCatalog(
  deployment: OxideDeployment,
  pinned: Pick<OxideBridge, "portal">,
  listings: readonly PositionListing[],
): PositionCatalog {
  const features = positionFeatures(deployment)
  const read = readPositions(deployment, features)
  const all = read.filter((p) => mainIs(p, pinned))
  const multiStep = multiStepFeature(deployment)
  // A vault rejected for its executor names what is wrong with the `multi_step` feature.
  const executorProblem = multiStep.rejected.map(describe).join("; ")
  const rejected = features.rejected.map((r) =>
    r.problem === "missing-executor" && executorProblem ? { ...r, detail: executorProblem } : r,
  )
  const listed: Position[] = []
  const errors: PositionConfigError[] = []
  for (const listing of listings) {
    const { featureId, exitOnly, name, curator, riskText } = listing
    const position = all.find((p) => p.featureId === featureId)
    const wrong = position && mismatch(listing, position)
    if (!position) {
      const detail = whyUnlisted(featureId, rejected, read, pinned)
      errors.push({ featureId, code: "position.unlisted", ...(detail ? { detail } : {}) })
    } else if (wrong) errors.push({ featureId, code: "position.mismatch", detail: wrong })
    else {
      const display = curator === undefined ? { name, riskText } : { name, curator, riskText }
      listed.push({ ...position, display, exitOnly: !!exitOnly })
    }
  }
  return { all, listed, errors, executor: multiStep.executor }
}

/** The listed positions, then every other one `held` names, as exit-only. */
export function selectPositions(
  catalog: PositionCatalog,
  held: (position: Position) => boolean,
): PositionsRegistry {
  const shown = new Set(catalog.listed.map((p) => p.featureId))
  const kept = catalog.all.filter((p) => !shown.has(p.featureId) && held(p))
  return {
    positions: [...catalog.listed, ...kept.map((p) => ({ ...p, exitOnly: true }))],
    errors: catalog.errors,
    executor: catalog.executor,
  }
}

const samePosition = (a: Position, b: Position) =>
  a.featureId === b.featureId &&
  a.exitOnly === b.exitOnly &&
  a.display === b.display &&
  a.position === b.position &&
  a.main === b.main

const sameRegistry = (a: PositionsRegistry | undefined, b: PositionsRegistry | undefined) =>
  a === b ||
  (!!a &&
    !!b &&
    a.errors === b.errors &&
    a.executor === b.executor &&
    a.positions.length === b.positions.length &&
    a.positions.every((p, i) => samePosition(p, b.positions[i]!)))

/**
 * The session's positions: undefined until `catalog` is read. A position holds a balance when
 * `scope` has one above zero on its L2 token.
 */
export function createPositions(deps: {
  catalog: ReadonlyStore<PositionCatalog | undefined>
  balances: ReadonlyStore<BalanceRecords>
  scope: ReadonlyStore<string | null>
}): ReadonlyStore<PositionsRegistry | undefined> {
  return derived(
    [deps.catalog, deps.balances, deps.scope] as const,
    (catalog, balances, scope) =>
      catalog &&
      selectPositions(catalog, (position) =>
        balances.entries.some(
          (e) =>
            e.scope === scope && e.atomic > 0n && sameAddress(e.token, position.position.l2Token),
        ),
      ),
    sameRegistry,
  )
}
