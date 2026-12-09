/** A SIPA set's factories by type, and what its forwarding table keys rows by. */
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

/** Whether `generation` is the intent factory's set: one factory for every type. */
export const isIntentGeneration = (generation: SipaGeneration): boolean => !!generation.sipaFactory

/** The factory that deploys the SIPAs of `intent` in `generation`. */
export function sipaFactoryOf(generation: SipaGeneration, intent: TypedIntent): Address {
  const factory = sipaFactoryFor(generation, INTENT_NAMES[intent])
  if (!factory) throw new Error(`The SIPA set has no ${INTENT_NAMES[intent]} factory`)
  return factory as Address
}

/** What `generation`'s forwarding table keys the rows of `intent` by: the intent on the intent factory's table, the
 *  type's factory otherwise. */
export function sipaRowKey(generation: SipaGeneration, intent: TypedIntent): Address | SipaIntent {
  return isIntentGeneration(generation) ? intent : sipaFactoryOf(generation, intent)
}

/** Whether `args` are the intent factory's deploy args. */
export const isIntentDeployArgs = (args: object): args is IntentSipaDeployArgs =>
  "forwardingTable" in args
