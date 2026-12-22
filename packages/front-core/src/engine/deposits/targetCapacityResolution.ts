import type { SipaPortalTerms } from "@obsidion/sdk"
import type { CapacityEligibility } from "../../oxide/portalCapacityEligibility"
import { portalCapacityKey, type PortalCapacityKey } from "../../oxide/portalCapacityStore"
import type { QueryState } from "../runtime/query"
import type { SipaDeposit } from "./sipaDeposits"
import type { CapacityTarget, TargetCapacity } from "./targetCapacity"

export function unprovenPortal(detail: string): CapacityEligibility {
  return { kind: "unsupported", reason: "portal-mismatch", detail }
}

export function targetRecord(
  target: CapacityTarget,
  view: { records: readonly SipaDeposit[]; loaded: boolean; failed: boolean },
): { record?: SipaDeposit; recordLoading: boolean } {
  const sipa = target.kind === "recorded" ? target.sipaAddress.toLowerCase() : undefined
  const record = sipa ? view.records.find((r) => r.sipaAddress.toLowerCase() === sipa) : undefined
  return { record, recordLoading: !!sipa && !record && (!view.loaded || view.failed) }
}

export interface TargetKeyRead {
  key?: PortalCapacityKey
  terms?: SipaPortalTerms
  error?: unknown
}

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

export function targetResolution(
  facts: {
    reading: boolean
    recordLoading: boolean
    read: TargetKeyRead | undefined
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
