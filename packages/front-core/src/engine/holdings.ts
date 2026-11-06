// The holdings the wallet shows: the pinned deployment's holding features joined with the profile's
// allowlist. The manifest says what exists; the profile says what shows, in what order.

import { holdingFeatures, multiStepFeature } from "@obsidion/core/oxide"
import type {
  ConversionKind,
  HoldingFeature,
  HoldingKind,
  MoveRail,
  MultiStepFeature,
  OxideBridge,
  OxideDeployment,
  SkyEscrow,
  SpotPair,
  TermsKind,
} from "@obsidion/core/oxide"
import type { Failure } from "@obsidion/core/errors"
import type { BalanceRecords } from "./balances"
import { WalletError } from "./errors"
import { derived } from "./store"
import type { ReadonlyStore } from "./store"

/** Where a yield holding's rate is read: Sky's savings rate, or the vault's share price over time. */
export type YieldSource = { kind: "sky-ssr" } | { kind: "sharePrice" }

/** A Chainlink-shaped USD feed. */
export interface PriceSource {
  kind: "chainlink"
  feed: string
}

interface ListingCommon {
  featureId: string
  /** The token the holding's bridge holds. */
  held: string
  /** The holding bridge's portal. */
  portal: string
  name: string
  riskText: string
  exitOnly?: boolean
}

export interface YieldListing extends ListingCommon {
  kind: "yield"
  curator?: string
  yield?: YieldSource
}

export interface SpotListing extends ListingCommon {
  kind: "spot"
  /** What the holding shows as; its token's symbol when absent. */
  symbol?: string
  price?: PriceSource
}

/** One entry of the profile's `holdings`. */
export type HoldingListing = YieldListing | SpotListing

export type YieldDisplay = Pick<YieldListing, "name" | "riskText" | "curator" | "yield">
export type SpotDisplay = Pick<SpotListing, "name" | "riskText" | "symbol" | "price">

interface HoldingCommon {
  featureId: string
  /** The bridge moves go to and from: Main's, or a spot holding's. */
  base: OxideBridge
  held: OxideBridge
  conversion: ConversionKind
  /** The port the holding's moves run on. */
  rail: MoveRail
  /** Set on every holding of the `executor` rail: core rejects a yield one without it. */
  executor: MultiStepFeature | undefined
  /** Users can only move out. */
  exitOnly: boolean
}

export interface YieldHolding extends HoldingCommon {
  kind: "yield"
  terms: TermsKind
  /** Set on the `skyEscrow` rail: the factory its moves out run through. */
  escrow?: SkyEscrow
  /** The spot holding the base is, with its price; absent when the base is Main. */
  baseHolding?: { featureId: string; price?: PriceSource }
  /** Absent on a held holding the profile does not list. */
  display?: YieldDisplay
}

export interface SpotHolding extends HoldingCommon {
  kind: "spot"
  feed?: string
  pair: SpotPair
  display?: SpotDisplay
}

/** A holding feature, whose moves route through its rail's port. */
export type Holding = YieldHolding | SpotHolding

export interface HoldingConfigError extends Failure {
  featureId: string
  /** The listing's kind. */
  kind: HoldingKind
}

/** Every usable holding of a deployment, and the profile's join with them. */
export interface HoldingCatalog {
  /** Manifest order, listed or not. */
  all: readonly Holding[]
  /** Profile order. */
  listed: readonly Holding[]
  /** Listed entries left out. */
  errors: readonly HoldingConfigError[]
}

export interface HoldingsRegistry<H extends Holding = Holding> {
  /** The listed holdings, then held ones the profile does not list. */
  holdings: readonly H[]
  errors: readonly HoldingConfigError[]
}

/** The session's holdings, one store per kind. */
export interface Holdings {
  yield: ReadonlyStore<HoldingsRegistry<YieldHolding> | undefined>
  spot: ReadonlyStore<HoldingsRegistry<SpotHolding> | undefined>
}

const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** The escrow rail only moves out: new moves in go through the engine's holding. */
const featureHolding = (
  { id, ...feature }: HoldingFeature,
  executor: MultiStepFeature | undefined,
): Holding => ({
  ...feature,
  featureId: id,
  executor: feature.rail === "executor" ? executor : undefined,
  exitOnly: feature.rail === "skyEscrow",
})

/**
 * The holdings of `deployment` whose base is `pinned`, Main, or a spot holding whose base is Main;
 * in manifest order. Only a yield holding takes a spot holding as its base. A malformed feature is
 * left out, never failing the others.
 */
export function deploymentHoldings(
  deployment: OxideDeployment,
  pinned: Pick<OxideBridge, "portal">,
): Holding[] {
  const { executor } = multiStepFeature(deployment)
  const onMain = (holding: Holding) => sameAddress(holding.base.portal, pinned.portal)
  const all = holdingFeatures(deployment).holdings.map((f) => featureHolding(f, executor))
  const spots = all.filter((h): h is SpotHolding => h.kind === "spot" && onMain(h))
  return all.flatMap((holding) => {
    if (onMain(holding)) return [holding]
    const base = spots.find((spot) => sameAddress(spot.held.portal, holding.base.portal))
    if (!base || holding.kind !== "yield") return []
    return [{ ...holding, baseHolding: { featureId: base.featureId } }]
  })
}

function mismatch(listing: HoldingListing, holding: Holding): string | undefined {
  if (listing.kind !== holding.kind) return `kind ${listing.kind}, feature ${holding.kind}`
  if (!sameAddress(listing.held, holding.held.underlying))
    return `held ${listing.held}, feature ${holding.held.underlying}`
  if (!sameAddress(listing.portal, holding.held.portal))
    return `portal ${listing.portal}, feature ${holding.held.portal}`
  return undefined
}

function listed(listing: HoldingListing, holding: Holding): Holding {
  const exitOnly = holding.exitOnly || !!listing.exitOnly
  const { name, riskText } = listing
  if (listing.kind === "spot" && holding.kind === "spot") {
    const { symbol, price } = listing
    const display = {
      name,
      riskText,
      ...(symbol === undefined ? {} : { symbol }),
      ...(price === undefined ? {} : { price }),
    }
    return { ...holding, display, exitOnly }
  }
  if (listing.kind !== "yield" || holding.kind !== "yield") {
    throw new WalletError("invariant", `${listing.featureId} is listed as another kind`)
  }
  const { curator, yield: rate } = listing
  const display = {
    name,
    riskText,
    ...(curator === undefined ? {} : { curator }),
    ...(rate === undefined ? {} : { yield: rate }),
  }
  return { ...holding, display, exitOnly }
}

/** A yield holding on a spot base carries the base's listed price. */
const withBasePrice = (holding: Holding, all: readonly Holding[]): Holding => {
  if (holding.kind !== "yield" || !holding.baseHolding) return holding
  const { featureId } = holding.baseHolding
  const base = all.find((h) => h.featureId === featureId)
  const price = base?.kind === "spot" ? base.display?.price : undefined
  return price ? { ...holding, baseHolding: { featureId, price } } : holding
}

/** `listings` joined with the holdings of `deployment`. */
export function holdingCatalog(
  deployment: OxideDeployment,
  pinned: Pick<OxideBridge, "portal">,
  listings: readonly HoldingListing[],
): HoldingCatalog {
  const all = deploymentHoldings(deployment, pinned)
  const rejected = holdingFeatures(deployment).rejected
  const joined: Holding[] = []
  const errors: HoldingConfigError[] = []
  for (const listing of listings) {
    const { featureId, kind } = listing
    const holding = all.find((p) => p.featureId === featureId)
    const wrong = holding && mismatch(listing, holding)
    const why = rejected.find((r) => r.id === featureId)
    if (!holding)
      errors.push({
        featureId,
        kind,
        code: "holding.unlisted",
        ...(why ? { detail: `${why.problem} ${why.detail}` } : {}),
      })
    else if (wrong) errors.push({ featureId, kind, code: "holding.mismatch", detail: wrong })
    else joined.push(listed(listing, holding))
  }
  return { all, listed: joined.map((holding) => withBasePrice(holding, joined)), errors }
}

/** The listed holdings, then every other one `held` names, as exit-only. */
function joinHoldings(catalog: HoldingCatalog, held: (holding: Holding) => boolean): Holding[] {
  const shown = new Set(catalog.listed.map((p) => p.featureId))
  const kept = catalog.all.filter((p) => !shown.has(p.featureId) && held(p))
  return [...catalog.listed, ...kept.map((p) => ({ ...p, exitOnly: true }))]
}

/** Every holding of the catalog, listed or not, in one list: what a service serves. */
export const catalogHoldings = (catalog: HoldingCatalog): Holding[] =>
  joinHoldings(catalog, () => true)

/**
 * An escrow holding whose token an executor holding of the list also holds is not shown: the
 * engine's holding moves the same shares, at no escrow tip.
 */
const superseded = (holding: Holding, all: readonly Holding[]) =>
  holding.rail === "skyEscrow" &&
  all.some((o) => o.rail === "executor" && sameAddress(o.held.l2Token, holding.held.l2Token))

/**
 * The listed holdings, then every other one `held` names, as exit-only; only `kind`'s if given.
 * One line per token: an escrow holding the engine's holding supersedes is left out.
 */
export function selectHoldings(
  catalog: HoldingCatalog,
  held: (holding: Holding) => boolean,
): HoldingsRegistry
export function selectHoldings<K extends HoldingKind>(
  catalog: HoldingCatalog,
  held: (holding: Holding) => boolean,
  kind: K,
): HoldingsRegistry<Extract<Holding, { kind: K }>>
export function selectHoldings(
  catalog: HoldingCatalog,
  held: (holding: Holding) => boolean,
  kind?: HoldingKind,
): HoldingsRegistry {
  const ofKind = (h: { kind: HoldingKind }) => kind === undefined || h.kind === kind
  const joined = joinHoldings(catalog, held)
  return {
    holdings: joined.filter((h) => ofKind(h) && !superseded(h, joined)),
    errors: catalog.errors.filter(ofKind),
  }
}

const sameHolding = (a: Holding, b: Holding) =>
  a.featureId === b.featureId &&
  a.exitOnly === b.exitOnly &&
  a.display === b.display &&
  a.held === b.held &&
  a.base === b.base

const sameRegistry = (a: HoldingsRegistry | undefined, b: HoldingsRegistry | undefined) =>
  a === b ||
  (!!a &&
    !!b &&
    a.errors.length === b.errors.length &&
    a.errors.every((e, i) => e === b.errors[i]) &&
    a.holdings.length === b.holdings.length &&
    a.holdings.every((p, i) => sameHolding(p, b.holdings[i]!)))

/**
 * The session's holdings: each store is undefined until `catalog` is read. A holding holds a
 * balance when `scope` has one above zero on its L2 token.
 */
export function createHoldings(deps: {
  catalog: ReadonlyStore<HoldingCatalog | undefined>
  balances: ReadonlyStore<BalanceRecords>
  scope: ReadonlyStore<string | null>
}): Holdings {
  const of = <K extends HoldingKind>(kind: K) =>
    derived(
      [deps.catalog, deps.balances, deps.scope] as const,
      (catalog, balances, scope) =>
        catalog &&
        selectHoldings(
          catalog,
          (holding) =>
            balances.entries.some(
              (e) =>
                e.scope === scope && e.atomic > 0n && sameAddress(e.token, holding.held.l2Token),
            ),
          kind,
        ),
      sameRegistry,
    )
  return { yield: of("yield"), spot: of("spot") }
}
