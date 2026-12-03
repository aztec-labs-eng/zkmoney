import { SipaIntent } from "@obsidion/l1-contracts/intent_sipa.js"
import { sipaRowKey, type SipaRoute, type TypedIntent } from "@obsidion/sdk"
import {
  bridgeUnderlying,
  requireNonZeroL1Address,
  sipaIntentToken,
  type SipaIntentName,
} from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { Address } from "viem"
import type { SipaDeposit } from "../engine/deposits/sipaDeposits"
import { WalletError } from "../engine/errors"

const INTENT_NAMES: Record<SipaIntent, SipaIntentName | undefined> = {
  [SipaIntent.None]: undefined,
  [SipaIntent.Deposit]: "deposit",
  [SipaIntent.Registration]: "registration",
  [SipaIntent.AddPasskey]: "add-passkey",
}

/** The row intent of a factory intent. */
export function sipaIntentName(intent: SipaIntent): SipaIntentName {
  const name = INTENT_NAMES[intent]
  if (!name)
    throw new WalletError("config.invalid", `SIPA intent ${intent} has no forwarding-table row`)
  return name
}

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
    | "sipaFactory"
    | "depositSIPAFactory"
    | "registrationSIPAFactory"
    | "addPasskeySIPAFactory"
  >,
  intent: TypedIntent = SipaIntent.Deposit,
  token: string = bridgeUnderlying(tuple),
): SipaRoute {
  return {
    forwardingTable: requireNonZeroL1Address(tuple.forwardingTable, "forwardingTable") as Address,
    token: requireNonZeroL1Address(
      sipaIntentToken(tuple, sipaIntentName(intent), token),
      "token",
    ) as Address,
    rowKey: sipaRowKey(tuple, intent),
  }
}

/** A recorded SIPA's forwarding-table row, less the token: the deployment's settlement token keys every one. */
export type SipaRecordRoute = Omit<SipaRoute, "token"> & { intent: TypedIntent }

/**
 * The record intent of a factory intent; a deposit's is the record's default. Null for an intent the
 * wallet never records.
 */
export function sipaRecordIntentOf(intent: SipaIntent): SipaDeposit["intent"] | null {
  if (intent === SipaIntent.Deposit) return undefined
  if (intent === SipaIntent.Registration) return "registration"
  if (intent === SipaIntent.AddPasskey) return "add-passkey"
  return null
}

/** The factory intent a recorded SIPA commits to. */
export function sipaRecordIntent(intent: SipaDeposit["intent"]): TypedIntent {
  if (intent === "registration") return SipaIntent.Registration
  if (intent === "add-passkey") return SipaIntent.AddPasskey
  return SipaIntent.Deposit
}

/** The row a recorded SIPA's sweeps route through. Undefined without an origin that names its table. */
export function sipaRecordRoute(
  record: Pick<SipaDeposit, "origin" | "intent">,
): SipaRecordRoute | undefined {
  const origin = record.origin
  const forwardingTable = sipaRecordTable(record)
  if (!origin || !forwardingTable) return undefined
  const intent = sipaRecordIntent(record.intent)
  return {
    forwardingTable,
    intent,
    rowKey: origin.protocol === "factory" ? origin.sipaFactory : intent,
  }
}

/** The forwarding table a recorded SIPA commits to, which names its set. None from before tables. */
export function sipaRecordTable(record: Pick<SipaDeposit, "origin">): Address | undefined {
  const origin = record.origin
  if (!origin || origin.protocol === "legacy-eoa") return undefined
  return origin.forwardingTable || undefined
}
