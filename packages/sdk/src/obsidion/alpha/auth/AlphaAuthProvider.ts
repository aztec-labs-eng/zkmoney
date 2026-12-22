import type { AuthWitnessProvider } from "@aztec-labs/entrypoints/interfaces"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import type { AuthWitness } from "@aztec-labs/stdlib/auth-witness"
import type { AlphaPasskeySet } from "../account/alphaPasskeySet.js"

export interface AlphaAuthProvider extends AuthWitnessProvider {
  getPubkeys(): Promise<[Buffer, Buffer]>
  getPasskeySet(): Promise<AlphaPasskeySet>
  createAuthWit(messageHash: Fr, opts?: { signal?: AbortSignal }): Promise<AuthWitness>
}
