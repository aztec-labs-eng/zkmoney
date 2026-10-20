import { SipaIntent } from "@oxide/l1-contracts"
import type { SipaRoute } from "@obsidion/sdk"
import { requireNonZeroL1Address } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { Address } from "viem"
import type { SIPADepositRecord } from "../core/services/deposits/SIPADepositStore"

/**
 * The deployment table's row for `intent`. A deposit settles in the deployment's token; a registration
 * or metadata update in its fee token.
 */
export function deploymentSipaRoute(
  tuple: Pick<OxideEnvTuple, "forwardingTable" | "token" | "feeToken">,
  intent: SipaIntent = SipaIntent.Deposit,
): SipaRoute {
  const token = intent === SipaIntent.Deposit ? tuple.token : tuple.feeToken ?? tuple.token
  return {
    forwardingTable: requireNonZeroL1Address(tuple.forwardingTable, "forwardingTable") as Address,
    token: requireNonZeroL1Address(token, "token") as Address,
    intent,
  }
}

/** A recorded SIPA's forwarding-table row, less the token: the deployment's settlement token keys every one. */
export type SipaRecordRoute = Omit<SipaRoute, "token">

/** The factory intent a recorded SIPA commits to. */
export function sipaRecordIntent(intent: SIPADepositRecord["intent"]): SipaIntent {
  if (intent === "registration") return SipaIntent.Registration
  if (intent === "metadata") return SipaIntent.UpdateMetadata
  return SipaIntent.Deposit
}

/** The row a recorded SIPA's sweeps route through. Undefined without an origin that names its table. */
export function sipaRecordRoute(
  record: Pick<SIPADepositRecord, "origin" | "intent">,
): SipaRecordRoute | undefined {
  const origin = record.origin
  if (origin?.protocol !== "account" || !origin.forwardingTable) return undefined
  return { forwardingTable: origin.forwardingTable, intent: sipaRecordIntent(record.intent) }
}

/** One cache key per row. */
export function sipaRouteKey(route: SipaRecordRoute): string {
  return `${route.forwardingTable.toLowerCase()}:${route.intent}`
}
