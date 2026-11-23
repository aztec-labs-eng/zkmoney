/**
 * What registration's reads take from the page: the pinned tuple, the page's L1 client and the
 * oxide env every onboarding rail builds. The web's page holds them as they are.
 */
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { PublicClient } from "viem"
import type { ChainFacts } from "../../oxide/chainFacts"
import type { createRegistrationSipaDeriver } from "../../oxide/oxideRegistrationDeps"
import type { QueryEntry } from "../runtime/query"

/** The oxide env a registration's address derives under, and the L1 client it was read through. */
export type RegistrationOxideEnv = Parameters<typeof createRegistrationSipaDeriver>[0]

/** The page's chain reads a registration takes. */
export interface RegistrationChain extends Pick<ChainFacts, "oxideTuple"> {
  /** An L1 client over the page's chain and RPC. */
  l1Client(): PublicClient
  /** The oxide env every onboarding rail builds. */
  oxideEnv: QueryEntry<RegistrationOxideEnv>
}

/** What a registration read takes: the page's chain reads. */
export interface RegistrationFacts {
  chain: RegistrationChain
}

/**
 * Read a manifest field a rail cannot run without — a thin manifest fails
 * here, naming the field, instead of as a TypeError deep in the flow.
 */
export function requireTupleField<K extends keyof OxideEnvTuple>(
  tuple: OxideEnvTuple,
  field: K,
): NonNullable<OxideEnvTuple[K]> {
  const value = tuple[field]
  if (value === undefined || value === null || (typeof value === "string" && !value.trim())) {
    // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
    throw new Error(`oxide manifest lacks ${String(field)}`)
  }
  return value
}
