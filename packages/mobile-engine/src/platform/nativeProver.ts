import { BBLazyPrivateKernelProver } from "@aztec-labs/bb-prover/client/lazy"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import type { Logger } from "@aztec-labs/foundation/log"
import { WASMSimulator } from "@aztec-labs/simulator/client"
import {
  serializePrivateExecutionSteps,
  type PrivateExecutionStep,
} from "@aztec-labs/stdlib/kernel"
import { ChonkProofWithPublicInputs } from "@aztec-labs/stdlib/proofs"
import { WalletError } from "@obsidion/core/errors"
import type { WebKitScope } from "./host"

/** A Chonk proof in the two forms the app's prover writes. */
export interface NativeProof {
  /** Whole fields, public inputs first. */
  proof: Uint8Array
  /** The form a transaction carries. */
  compressed: Uint8Array
}

/** Proves a transaction's steps, as `serializePrivateExecutionSteps` writes them. */
export type NativeProve = (steps: Uint8Array) => Promise<NativeProof>

/**
 * The app's native prover of this build's Aztec major (docs/mobile/README.md, "The bridge").
 * Absent in a plain browser, and in an app that carries no prover of that version. `proved` runs
 * once the app replies with a proof, which ends a payment's proving step.
 */
export function nativeProve(
  scope: WebKitScope,
  aztecMajor: string,
  proved: () => void,
): NativeProve | undefined {
  const handler = scope.webkit?.messageHandlers?.[`zkmProverV${aztecMajor}`]
  if (!handler) return undefined
  return async (steps) => {
    const text = Buffer.from(steps.buffer, steps.byteOffset, steps.byteLength).toString("base64")
    const reply = (await handler.postMessage(text)) as
      | { proof?: unknown; compressed?: unknown }
      | undefined
    if (typeof reply?.proof !== "string" || typeof reply.compressed !== "string") {
      throw new WalletError("tx.failed", "the app's prover replied without a proof")
    }
    proved()
    return {
      proof: Buffer.from(reply.proof, "base64"),
      compressed: Buffer.from(reply.compressed, "base64"),
    }
  }
}

/** The proof's fields. An empty compressed form would send a transaction with no proof. */
function fields({ proof, compressed }: NativeProof): Uint8Array[] {
  if (proof.length === 0 || proof.length % Fr.SIZE_IN_BYTES !== 0 || compressed.length === 0) {
    throw new WalletError(
      "tx.failed",
      `the app's prover wrote ${proof.length} bytes of proof and ${compressed.length} compressed`,
    )
  }
  return Array.from({ length: proof.length / Fr.SIZE_IN_BYTES }, (_, i) =>
    proof.subarray(i * Fr.SIZE_IN_BYTES, (i + 1) * Fr.SIZE_IN_BYTES),
  )
}

/**
 * The PXE's own prover, with a transaction's Chonk proof made by the app's native prover in place
 * of bb.js (docs/mobile/README.md, "Proving").
 */
export class NativeChonkProver extends BBLazyPrivateKernelProver {
  constructor(private readonly prove: NativeProve, logger: Logger) {
    super(new WASMSimulator(), { logger })
  }

  override async createChonkProof(
    steps: PrivateExecutionStep[],
  ): Promise<ChonkProofWithPublicInputs> {
    const made = await this.prove(serializePrivateExecutionSteps(steps))
    const proof = ChonkProofWithPublicInputs.fromBufferArray(fields(made))
    proof.compressedProof = Buffer.from(made.compressed)
    return proof
  }
}
