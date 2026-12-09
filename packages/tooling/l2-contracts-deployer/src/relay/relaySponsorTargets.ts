/**
 * The addresses that a deployment's RelaySponsor pays calls to: `RELAY_SPONSORED_FUNCTIONS` gives each sponsored
 * function a target kind, and this turns a kind into the addresses that the oxide manifest lists for it.
 */
import { isAllZeroHex } from "@obsidion/core/oxide"
import type { OxideEnvTuple, OxideFeature, SipaGeneration } from "@obsidion/core/types"
import {
  RELAY_SPONSORED_FUNCTIONS,
  relaySponsoredSelector,
  type RelaySponsoredFunction,
  type RelaySponsoredTarget,
} from "@obsidion/l1-contracts/relay_sponsored_functions.js"
import type { OpenTarget } from "./relaySponsorInputs.js"

/** The Etherplan project of the feature that deploys the RelayWithdrawalAdapter, and the adapter's name in it. */
export const RELAY_FEATURE_PROJECT = "relay"
export const RELAY_EXIT_ADAPTER_CONTRACT = "relayWithdrawalAdapter"
const MIGRATION_FEATURE_PROJECT = "migration"

/** What the targets are read from. */
export interface RelayTargetSources {
  /** Every bridge of the pinned deployment. */
  bridges: readonly OxideEnvTuple[]
  /** The `FPCFunderFeePool` of the deployment's fees. */
  fpcFunderFeePool?: string
  /** The RelayWithdrawalAdapter, when the manifest does not list it. */
  exitAdapter?: string
}

/** One gas limit to set on the sponsor. */
export interface SponsoredLimit extends RelaySponsoredFunction {
  /** The L1 address, in lower case. */
  address: string
  selector: number
}

const isL1Address = (value: unknown): value is string =>
  typeof value === "string" && /^0x[0-9a-fA-F]{40}$/.test(value) && !isAllZeroHex(value)

function features(bridges: readonly OxideEnvTuple[], project: string): OxideFeature[] {
  const byId = new Map<string, OxideFeature>()
  for (const bridge of bridges) {
    for (const feature of bridge.features ?? []) {
      if (feature.project === project) byId.set(feature.id, feature)
    }
  }
  return [...byId.values()]
}

/** A bridge's SIPA contract sets, the one it serves now first. */
function generations(bridge: OxideEnvTuple): SipaGeneration[] {
  return [bridge, ...(bridge.priorSipaGenerations ?? [])]
}

/** The addresses of each target kind, in lower case and without duplicates. A kind with none is empty. */
export function relayTargets(sources: RelayTargetSources): Record<RelaySponsoredTarget, string[]> {
  const { bridges } = sources
  const sets = bridges.flatMap(generations).filter((set) => set.depositSubsidy)
  const candidates: Record<RelaySponsoredTarget, (string | number | boolean | undefined)[]> = {
    exitAdapter: sources.exitAdapter
      ? [sources.exitAdapter]
      : features(bridges, RELAY_FEATURE_PROJECT).map(
          (feature) => feature.contracts[RELAY_EXIT_ADAPTER_CONTRACT],
        ),
    // A set has the intent factory or a factory per SIPA type, and its subsidy takes that factory's deploy call.
    depositSubsidy: sets.filter((set) => !set.sipaFactory).map((set) => set.depositSubsidy),
    intentDepositSubsidy: sets.filter((set) => set.sipaFactory).map((set) => set.depositSubsidy),
    migrationSourcePortal: features(bridges, MIGRATION_FEATURE_PROJECT).map(
      (feature) => feature.variables.sourcePortal,
    ),
    fpcFunderFeePool: [sources.fpcFunderFeePool],
    entryPoint: bridges.map((bridge) => bridge.entryPoint),
  }
  return Object.fromEntries(
    Object.entries(candidates).map(([kind, values]) => [
      kind,
      [...new Set(values.filter(isL1Address).map((value) => value.toLowerCase()))],
    ]),
  ) as Record<RelaySponsoredTarget, string[]>
}

/**
 * The gas limits to set for a deployment, and the target kinds that it has no address for. An open target is left
 * out unless `openTargets` names it.
 */
export function sponsoredLimits(
  sources: RelayTargetSources,
  openTargets: readonly OpenTarget[],
): {
  limits: SponsoredLimit[]
  missing: RelaySponsoredTarget[]
  skippedOpen: RelaySponsoredTarget[]
} {
  const targets = relayTargets(sources)
  const missing = new Set<RelaySponsoredTarget>()
  const skippedOpen = new Set<RelaySponsoredTarget>()
  const limits: SponsoredLimit[] = []
  for (const fn of RELAY_SPONSORED_FUNCTIONS) {
    if (fn.open && !(openTargets as readonly string[]).includes(fn.target)) {
      skippedOpen.add(fn.target)
      continue
    }
    if (targets[fn.target].length === 0) missing.add(fn.target)
    for (const address of targets[fn.target]) {
      limits.push({ ...fn, address, selector: relaySponsoredSelector(fn) })
    }
  }
  return { limits, missing: [...missing], skippedOpen: [...skippedOpen] }
}
