import type { Address } from "viem"
import type { EnsNames } from "../core/services/ens"
import { UNREAD, type QueryState } from "../engine/runtime/query"
import { useStore } from "./useStore"

const nameOf = (state: QueryState<string | null>) => (state.status === "ready" ? state.value : null)

/** The address's ENS primary name, or null until one resolves (or when it has none). */
export function useEnsName(address: string | undefined, names: EnsNames): string | null {
  return useStore(address ? names(address as Address) : UNREAD, nameOf)
}
