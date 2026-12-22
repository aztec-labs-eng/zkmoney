import { sipaFactoryFor, type SipaIntentName } from "@obsidion/core/oxide"
import type { SipaGeneration } from "@obsidion/core/types"
import { SipaIntent, type IntentSipaDeployArgs } from "@obsidion/l1-contracts/intent_sipa.js"

export { SipaIntent as OxideSipaIntent }
import type { Address } from "viem"

export const INTENT_NAMES = {
  [SipaIntent.Deposit]: "deposit",
  [SipaIntent.Registration]: "registration",
  [SipaIntent.AddPasskey]: "add-passkey",
} as const satisfies Partial<Record<SipaIntent, SipaIntentName>>

export type TypedIntent = keyof typeof INTENT_NAMES

export const isIntentGeneration = (generation: SipaGeneration): boolean => !!generation.sipaFactory

export function sipaFactoryOf(generation: SipaGeneration, intent: TypedIntent): Address {
  const factory = sipaFactoryFor(generation, INTENT_NAMES[intent])
  if (!factory) throw new Error(`The SIPA set has no ${INTENT_NAMES[intent]} factory`)
  return factory as Address
}

export function sipaRowKey(generation: SipaGeneration, intent: TypedIntent): Address | SipaIntent {
  return isIntentGeneration(generation) ? intent : sipaFactoryOf(generation, intent)
}

export const isIntentDeployArgs = (args: object): args is IntentSipaDeployArgs =>
  "forwardingTable" in args
