// The profile's positions, joined with the deployment through the wallet registry's own join.
import type { MultiStepFeature, PositionConversion } from "@obsidion/core/oxide"
import type { VaultConversions } from "@obsidion/sdk"
import { WalletError } from "../../../engine/errors"
import type { Position, PositionCatalog } from "../../../engine/positions"
import type { PositionAvailability, PositionSummary } from "./types"

/** A vault or token position, which moves through the executor's routes. */
export type VaultPosition = Exclude<Position, { kind: "sky" }> & {
  executor: MultiStepFeature
}

export interface ListedPosition {
  summary: PositionSummary
  /** Set when `summary.availability` is `ready`. */
  position?: VaultPosition
}

const isVault = (position: Position): position is VaultPosition =>
  position.kind !== "sky" && position.executor !== undefined

function listed(position: Position, conversions: VaultConversions): ListedPosition {
  const { featureId, display } = position
  const conversion: PositionConversion | undefined =
    position.kind === "sky" ? undefined : position.conversion
  const summary = {
    featureId,
    kind: position.kind,
    name: display?.name,
    conversion,
    exitOnly: position.exitOnly,
  }
  if (!isVault(position)) {
    const detail = `a ${position.kind} position has no route`
    return { summary: { ...summary, availability: "noRoute", detail } }
  }
  if (!conversions[position.conversion]) {
    const detail = `conversion ${position.conversion} has no implementation`
    return { summary: { ...summary, availability: "noRoute", detail } }
  }
  return { summary: { ...summary, availability: "ready" }, position }
}

/** The catalog's listed positions, then the entries it left out. */
export function listPositions(
  catalog: PositionCatalog,
  conversions: VaultConversions,
): ListedPosition[] {
  return [
    ...catalog.listed.map((position) => listed(position, conversions)),
    ...catalog.errors.map(({ featureId, code, detail }) => ({
      summary: {
        featureId,
        availability: code.replace("position.", "") as PositionAvailability,
        ...(detail ? { detail } : {}),
      },
    })),
  ]
}

/** The listed position, ready to move; a `WalletError` names why not. */
export function readyPosition(list: readonly ListedPosition[], featureId: string): VaultPosition {
  const found = list.find((l) => l.summary.featureId === featureId)
  if (!found) throw new WalletError("position.unknown", featureId)
  const { summary, position } = found
  if (position) return position
  const availability = summary.availability as Exclude<PositionAvailability, "ready">
  throw new WalletError(`position.${availability}`, summary.detail ?? featureId)
}
