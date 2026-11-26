import type { SipaRoute } from "@obsidion/sdk"
import {
  bridgeUnderlying,
  requireNonZeroL1Address,
  sipaFactoryOf,
  sipaIntentToken,
  type SipaIntentName,
} from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { Address } from "viem"
import type { SipaDeposit } from "../engine/deposits/sipaDeposits"

/**
 * The deployment table's row for `intent` and `token`, by the one fee-token rule: a deposit settles on the row of the
 * token it funds, the bridge's own by default; every other intent on the fee token's row.
 */
export function deploymentSipaRoute(
  tuple: Pick<
    OxideEnvTuple,
    | "forwardingTable"
    | "token"
    | "underlying"
    | "feeToken"
    | "depositSIPAFactory"
    | "registrationSIPAFactory"
    | "addPasskeySIPAFactory"
  >,
  intent: SipaIntentName = "deposit",
  token: string = bridgeUnderlying(tuple),
): SipaRoute {
  return {
    forwardingTable: requireNonZeroL1Address(tuple.forwardingTable, "forwardingTable") as Address,
    token: requireNonZeroL1Address(sipaIntentToken(tuple, intent, token), "token") as Address,
    sipaFactory: requireNonZeroL1Address(
      sipaFactoryOf(tuple, intent),
      `${intent} SIPA factory`,
    ) as Address,
  }
}

/**
 * A recorded SIPA's forwarding-table row, less the token: the deployment's settlement token keys every one. `intent`
 * names the row's terms.
 */
export type SipaRecordRoute = Omit<SipaRoute, "token"> & { intent: SipaIntentName }

/** The record intent of a row intent; a deposit's is the record's default. */
export function sipaRecordIntentOf(intent: SipaIntentName): SipaDeposit["intent"] {
  return intent === "deposit" ? undefined : intent
}

/** The row intent a recorded SIPA commits to. */
export function sipaRecordIntent(intent: SipaDeposit["intent"]): SipaIntentName {
  return intent ?? "deposit"
}

/** The row a recorded SIPA's sweeps route through. Undefined without an origin that names its table. */
export function sipaRecordRoute(
  record: Pick<SipaDeposit, "origin" | "intent">,
): SipaRecordRoute | undefined {
  const origin = record.origin
  if (origin?.protocol !== "account" || !origin.forwardingTable) return undefined
  return {
    forwardingTable: origin.forwardingTable,
    sipaFactory: origin.sipaFactory,
    intent: sipaRecordIntent(record.intent),
  }
}

/** One cache key per row. */
export function sipaRouteKey(route: SipaRecordRoute): string {
  return `${route.forwardingTable.toLowerCase()}:${route.sipaFactory.toLowerCase()}`
}
