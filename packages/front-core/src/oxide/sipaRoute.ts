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

export function sipaIntentName(intent: SipaIntent): SipaIntentName {
  const name = INTENT_NAMES[intent]
  if (!name)
    throw new WalletError("config.invalid", `SIPA intent ${intent} has no forwarding-table row`)
  return name
}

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

export type SipaRecordRoute = Omit<SipaRoute, "token"> & { intent: TypedIntent }

export function sipaRecordIntentOf(intent: SipaIntent): SipaDeposit["intent"] | null {
  if (intent === SipaIntent.Deposit) return undefined
  if (intent === SipaIntent.Registration) return "registration"
  if (intent === SipaIntent.AddPasskey) return "add-passkey"
  return null
}

export function sipaRecordIntent(intent: SipaDeposit["intent"]): TypedIntent {
  if (intent === "registration") return SipaIntent.Registration
  if (intent === "add-passkey") return SipaIntent.AddPasskey
  return SipaIntent.Deposit
}

export function sipaRecordRoute(
  record: Pick<SipaDeposit, "origin" | "intent">,
): SipaRecordRoute | undefined {
  const origin = record.origin
  if (!origin || origin.protocol === "legacy-eoa" || !origin.forwardingTable) return undefined
  const intent = sipaRecordIntent(record.intent)
  return {
    forwardingTable: origin.forwardingTable,
    intent,
    rowKey: origin.protocol === "factory" ? origin.sipaFactory : intent,
  }
}
