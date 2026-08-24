/**
 * The wallet's local mirror of the SIPA-intents shared-lib contract (docs/proposals/sipa-intents.md,
 * built on feat/sipa-intents-wallet): a SIPA binds `(implementation, intentHash)` where the clone's
 * implementation IS the intent type, and an intent builder produces everything a broadcast and a
 * sweep need. Screens code against these shapes now and swap this import for the shared lib when it
 * lands. Only surfaces the coordinator pinned are mirrored — the note's field names and the
 * broadcast arg order are deliberately absent until Phase 2 hands them over (by-name surfaces are
 * where silent breakage hides), and the 8-field RegistrationRecord stays the shared lib's to define.
 */

import type { Address, Hex } from "viem"

/** What an intent builder produces: the intent type, its revealed data, and its proofs. */
export interface IntentBuild {
  /** The `XxxSIPA` implementation the clone points at — the intent type. */
  implementation: Address
  /** Revealed at sweep; `intentHash = keccak256(intentData)` is the CREATE2 commitment. */
  intentData: Hex
  /** Opaque to the base and the relayer; verified by the implementation's `_execute`. */
  proofs: Hex
}

export type IntentBuilder<Input> = (input: Input) => Promise<IntentBuild>

/**
 * The deposit intent's input: the recipient lives INSIDE intentData (there is no recipient word in
 * the CREATE2 args), so a plain deposit is this builder with no proofs.
 */
export interface DepositIntentInput {
  recipientL2Address: Hex
}

/** The registration intent's input, from today's claim session outputs — already encoded upstream. */
export interface RegistrationIntentInput {
  registrationData: Hex
  /** abi-packed consent + domain auth + fee waiver, exactly as the sweep reveals them. */
  proofs: Hex
}

/**
 * Shapes today's registration-session outputs into the intent triple. The implementation address
 * comes from the deployment manifest (per-intent fields, names confirmed at the deploy phase — see
 * intentCutover.ts's probe); encoding stays upstream so this adapter cannot drift from the contract.
 */
export function registrationIntentBuild(
  implementation: Address,
  input: RegistrationIntentInput,
): IntentBuild {
  return { implementation, intentData: input.registrationData, proofs: input.proofs }
}
