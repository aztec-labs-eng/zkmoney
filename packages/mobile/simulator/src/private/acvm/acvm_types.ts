// Minimal WitnessMap type inline to avoid wasm dep
// export type WitnessMap = Map<number, string>
import type { WitnessMap } from "@aztec/noir-acvm_js"

/**
 * ACVMField
 */
export type ACVMField = string

/**
 * The format for witnesses of the ACVM.
 */
export type ACVMWitness = WitnessMap
