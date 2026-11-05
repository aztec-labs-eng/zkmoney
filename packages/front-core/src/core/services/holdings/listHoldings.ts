// The profile's holdings, joined with the deployment through the wallet registry's own join.
import type { ConversionKind, HoldingKind, MultiStepFeature } from "@obsidion/core/oxide"
import type { HoldingAdapters } from "@obsidion/sdk"
import { WalletError } from "../../../engine/errors"
import type { Holding, HoldingCatalog, SpotHolding } from "../../../engine/holdings"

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

/** A holding a move reaches through the executor's routes. */
export type ReadyHolding = Holding & { executor: MultiStepFeature }

export interface ListedHolding {
  summary: HoldingSummary
  /** Set when `summary.availability` is `ready`. */
  holding?: ReadyHolding
}

const isRouted = (holding: Holding): holding is ReadyHolding => holding.executor !== undefined

/** Why no move reaches `holding`, if none does. */
function noRoute(holding: Holding, adapters: HoldingAdapters): string | undefined {
  if (!isRouted(holding)) return `the ${holding.kind} holding has no executor`
  if (!adapters.conversions[holding.conversion]) {
    return `conversion ${holding.conversion} has no implementation`
  }
  if (holding.kind === "yield" && !adapters.terms[holding.terms]) {
    return `terms ${holding.terms} have no implementation`
  }
  return undefined
}

function listed(holding: Holding, adapters: HoldingAdapters): ListedHolding {
  const { featureId, display, kind, conversion, exitOnly } = holding
  const summary = { featureId, kind, name: display?.name, conversion, exitOnly }
  const detail = noRoute(holding, adapters)
  if (detail || !isRouted(holding)) {
    return { summary: { ...summary, availability: "noRoute", ...(detail ? { detail } : {}) } }
  }
  return { summary: { ...summary, availability: "ready" }, holding }
}

/** The catalog's listed holdings, then the entries it left out. */
export function listHoldings(catalog: HoldingCatalog, adapters: HoldingAdapters): ListedHolding[] {
  return [
    ...catalog.listed.map((holding) => listed(holding, adapters)),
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
