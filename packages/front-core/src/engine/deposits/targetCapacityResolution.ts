/**
 * How the bucket of an address the wallet shows resolves: the record a recorded target names, the
 * key its reads answer, and why capacity is unknown while no store is named. The front's hook holds
 * the reads and the store, and names the words for an address whose portal nothing proves.
 */
import type { SipaPortalTerms } from "@obsidion/sdk"
import type { CapacityEligibility } from "../../oxide/portalCapacityEligibility"
import { portalCapacityKey, type PortalCapacityKey } from "../../oxide/portalCapacityStore"
import type { QueryState } from "../runtime/query"
import type { SipaDeposit } from "./sipaDeposits"
import type { CapacityTarget, TargetCapacity } from "./targetCapacity"

/** Why capacity is unknown for an address whose portal nothing proves; `detail` is the front's words. */
export function unprovenPortal(detail: string): CapacityEligibility {
  return { kind: "unsupported", reason: "portal-mismatch", detail }
}

/** A recorded target's record once the stored records name it, and whether they are still loading. */
export function targetRecord(
  target: CapacityTarget,
  view: { records: readonly SipaDeposit[]; loaded: boolean; failed: boolean },
): { record?: SipaDeposit; recordLoading: boolean } {
  const sipa = target.kind === "recorded" ? target.sipaAddress.toLowerCase() : undefined
  const record = sipa ? view.records.find((r) => r.sipaAddress.toLowerCase() === sipa) : undefined
  // Until the stored records load, a missing record is not yet evidence of a missing origin.
  return { record, recordLoading: !!sipa && !record && (!view.loaded || view.failed) }
}

/** What a target's key reads answered: the key, the recorded row's terms that name it, or a failure. */
export interface TargetKeyRead {
  key?: PortalCapacityKey
  terms?: SipaPortalTerms
  error?: unknown
}

/** The active bucket's key, or the recorded row's terms and the key they name; undefined while both read. */
export function targetKeyRead(
  activeKey: QueryState<PortalCapacityKey>,
  rowTerms: QueryState<SipaPortalTerms>,
  l1ChainId: number,
): TargetKeyRead | undefined {
  if (activeKey.status === "ready") return { key: activeKey.value }
  if (rowTerms.status === "ready")
    return {
      terms: rowTerms.value,
      key: portalCapacityKey({
        chainId: l1ChainId,
        portal: rowTerms.value.portal,
        token: rowTerms.value.token,
      }),
    }
  if (activeKey.status === "failed") return { error: activeKey.error }
  if (rowTerms.status === "failed") return { error: rowTerms.error }
  return undefined
}

/**
 * How far the bucket's key resolved, and why capacity is unknown while no store is named. `unproven`
 * is what an address whose portal nothing proves reports.
 */
export function targetResolution(
  facts: {
    /** A read of the key exists: the active key's, or the recorded row's terms. */
    reading: boolean
    recordLoading: boolean
    read: TargetKeyRead | undefined
    /** The bucket's store is named. */
    named: boolean
  },
  unproven: CapacityEligibility,
): Pick<TargetCapacity, "resolution" | "unknown"> {
  const { reading, recordLoading, read, named } = facts
  if (!reading)
    return recordLoading
      ? { resolution: "pending", unknown: { kind: "checking" } }
      : { resolution: "missing", unknown: unproven }
  if (read?.error !== undefined)
    return {
      resolution: "failed",
      unknown: {
        kind: "unavailable",
        error: read.error instanceof Error ? read.error : new Error(String(read.error)),
      },
    }
  return named
    ? { resolution: "resolved" }
    : { resolution: "pending", unknown: { kind: "checking" } }
}
