// The profile's holdings, joined with the deployment through the wallet registry's own join.
import type {
  ConversionKind,
  HoldingKind,
  MoveRail,
  MultiStepFeature,
  SkyEscrow,
} from "@obsidion/core/oxide"
import type { HoldingAdapters } from "@obsidion/sdk"
import { WalletError } from "../../../engine/errors"
import type { Holding, HoldingCatalog, SpotHolding, YieldHolding } from "../../../engine/holdings"

/**
 * `ready`: a listed holding whose route, conversion and terms have an implementation. `noRoute`: a
 * listed holding no move reaches. `unlisted`, `mismatch`: the profile names a feature the manifest
 * lacks, or disagrees with it.
 */
export type HoldingAvailability = "ready" | "noRoute" | "unlisted" | "mismatch"

export interface HoldingSummary {
  featureId: string
  /** The listing's, or the feature's for a held holding the profile does not list. */
  kind: HoldingKind
  /** The profile's name, absent on an entry the manifest lacks. */
  name?: string
  conversion?: ConversionKind
  /** Held but not listed: it takes moves out only. */
  exitOnly?: boolean
  availability: HoldingAvailability
  detail?: string
}

/** A holding a move reaches: through the executor's routes, or the Sky escrow's. */
export type ReadyHolding =
  | (Holding & { rail: "executor"; executor: MultiStepFeature })
  | (YieldHolding & { rail: "skyEscrow"; escrow: SkyEscrow })

export interface ListedHolding {
  summary: HoldingSummary
  /** Set when `summary.availability` is `ready`. */
  holding?: ReadyHolding
}

const isRouted = (holding: Holding): holding is ReadyHolding =>
  holding.rail === "skyEscrow"
    ? holding.kind === "yield" && holding.escrow !== undefined
    : holding.executor !== undefined

/** Why no move reaches `holding`, if none does. */
function noRoute(
  holding: Holding,
  adapters: HoldingAdapters,
  bound: (rail: MoveRail) => boolean,
): string | undefined {
  if (!bound(holding.rail)) return `no port serves the ${holding.rail} rail`
  if (!isRouted(holding)) return `the ${holding.kind} holding has no executor`
  if (holding.rail === "skyEscrow") return undefined
  if (!adapters.conversions[holding.conversion]) {
    return `conversion ${holding.conversion} has no implementation`
  }
  if (holding.kind === "yield" && !adapters.terms[holding.terms]) {
    return `terms ${holding.terms} have no implementation`
  }
  return undefined
}

function listed(
  holding: Holding,
  adapters: HoldingAdapters,
  bound: (rail: MoveRail) => boolean,
): ListedHolding {
  const { featureId, display, kind, conversion, exitOnly } = holding
  const summary = { featureId, kind, name: display?.name, conversion, exitOnly }
  const detail = noRoute(holding, adapters, bound)
  if (detail || !isRouted(holding)) {
    return { summary: { ...summary, availability: "noRoute", ...(detail ? { detail } : {}) } }
  }
  return { summary: { ...summary, availability: "ready" }, holding }
}

/** The catalog's listed holdings, then the entries it left out; `bound` says which rails have a port. */
export function listHoldings(
  catalog: HoldingCatalog,
  adapters: HoldingAdapters,
  bound: (rail: MoveRail) => boolean = () => true,
): ListedHolding[] {
  return [
    ...catalog.listed.map((holding) => listed(holding, adapters, bound)),
    ...catalog.errors.map(({ featureId, kind, code, detail }) => ({
      summary: {
        featureId,
        kind,
        availability: code.replace("holding.", "") as HoldingAvailability,
        ...(detail ? { detail } : {}),
      },
    })),
  ]
}

/** The listed holding, ready to move; a `WalletError` names why not. */
export function readyHolding(list: readonly ListedHolding[], featureId: string): ReadyHolding {
  const found = list.find((l) => l.summary.featureId === featureId)
  if (!found) throw new WalletError("holding.unknown", featureId)
  const { summary, holding } = found
  if (holding) return holding
  const availability = summary.availability as Exclude<HoldingAvailability, "ready">
  throw new WalletError(`holding.${availability}`, summary.detail ?? featureId)
}

/** The listed spot holding, ready to move; a `WalletError` names why not. */
export function readySpot(
  list: readonly ListedHolding[],
  featureId: string,
): ReadyHolding & SpotHolding {
  const holding = readyHolding(list, featureId)
  if (holding.kind !== "spot") {
    throw new WalletError("holding.noRoute", `${featureId} is no spot holding`)
  }
  return holding
}
