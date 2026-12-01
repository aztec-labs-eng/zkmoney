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

/**
 * A proof the app proves while the PXE makes its steps: `step` sends one step, as
 * `serializePrivateExecutionSteps` writes a list of one, and `finish` replies with the proof.
 */
export interface NativeStream {
  step(step: Uint8Array, first: boolean): Promise<void>
  finish(): Promise<NativeProof>
}

/**
 * Proves a transaction's steps, as `serializePrivateExecutionSteps` writes them. `stream` is there
 * when the app can prove steps as they arrive.
 */
export type NativeProve = ((steps: Uint8Array) => Promise<NativeProof>) & { stream?: NativeStream }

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
  const base64 = (bytes: Uint8Array) =>
    Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64")
  const proof = (reply: unknown): NativeProof => {
    const { proof, compressed } = (reply ?? {}) as { proof?: unknown; compressed?: unknown }
    if (typeof proof !== "string" || typeof compressed !== "string") {
      throw new WalletError("tx.failed", "the app's prover replied without a proof")
    }
    proved()
    return { proof: Buffer.from(proof, "base64"), compressed: Buffer.from(compressed, "base64") }
  }
  const prove: NativeProve = async (steps) => proof(await handler.postMessage(base64(steps)))
  if (handler.streams === true) {
    prove.stream = {
      step: async (step, first) => {
        await handler.postMessage({ step: base64(step), first })
      },
      finish: async () => proof(await handler.postMessage({ finish: true })),
    }
  }
  return prove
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
  /** The steps of the proof being streamed, and each step's delivery. */
  private streamed?: { steps: PrivateExecutionStep[]; sent: Promise<unknown>[] }

  constructor(private readonly prove: NativeProve, private readonly logger: Logger) {
    super(new WASMSimulator(), { logger })
  }

  /**
   * The list the PXE pushes a proof's steps to (patches/@aztec-labs__pxe@6.0.0.patch). Each step
   * goes to the app as it is pushed, so the app proves while the PXE makes the next one.
   */
  startChonkProof(): PrivateExecutionStep[] | undefined {
    const stream = this.prove.stream
    if (!stream) return undefined
    const steps: PrivateExecutionStep[] = []
    // Each delivery settles with its failure, which createChonkProof rethrows.
    const sent: Promise<unknown>[] = []
    steps.push = (...items) => {
      for (const step of items) {
        const first = sent.length === 0
        sent.push(
          stream.step(serializePrivateExecutionSteps([step]), first).then(
            () => undefined,
            (e: unknown) => e ?? new Error("a streamed step failed"),
          ),
        )
      }
      return Array.prototype.push.apply(steps, items)
    }
    this.streamed = { steps, sent }
    return steps
  }

  override async createChonkProof(
    steps: PrivateExecutionStep[],
  ): Promise<ChonkProofWithPublicInputs> {
    const streamed = this.streamed
    this.streamed = undefined
    let made: NativeProof | undefined
    if (streamed?.steps === steps && this.prove.stream) {
      try {
        const failed = (await Promise.all(streamed.sent)).find((e) => e !== undefined)
        if (failed !== undefined) throw failed
        made = await this.prove.stream.finish()
      } catch (e) {
        this.logger.warn(`The streamed proof failed, so the app proves the steps in one go: ${e}`)
      }
    }
    made ??= await this.prove(serializePrivateExecutionSteps(steps))
    const proof = ChonkProofWithPublicInputs.fromBufferArray(fields(made))
    proof.compressedProof = Buffer.from(made.compressed)
    return proof
  }
}
