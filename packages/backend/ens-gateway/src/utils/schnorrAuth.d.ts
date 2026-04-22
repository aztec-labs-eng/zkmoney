/**
 * Schnorr auth utilities for tag registration and updates.
 *
 * Uses @aztec/foundation's Schnorr (backed by BarretenbergSync WASM)
 * with a dedicated domain separator for tag auth.
 */
import { Schnorr, SchnorrSignature } from "@aztec/foundation/crypto/schnorr";
import { Fr } from "@aztec/foundation/curves/bn254";
import { Point } from "@aztec/foundation/curves/grumpkin";
import type { GrumpkinScalar } from "@aztec/foundation/curves/grumpkin";
/**
 * Dedicated domain separator for tag auth — distinct from any Aztec DomainSeparator enum value.
 * ASCII for "OBSITAGA" (Obsidion Tag Auth).
 */
export declare const TAG_AUTH_SK = 5711218851870492481n;
export declare function deriveTagSigningKey(secretKey: Fr): GrumpkinScalar;
export declare function computeRegisterMessage(tag: string, l2Address: string, taggingPublicKey: string): Buffer;
export declare function computeUpdateMessage(oldTag: string, newTag: string, l2Address: string): Buffer;
export declare function verifyTagSignature(msg: Buffer, pubKey: Point, sig: SchnorrSignature): Promise<boolean>;
/**
 * Call once on server start to avoid cold-start latency on first request.
 */
export declare function warmupBarretenberg(): Promise<void>;
export { Schnorr, SchnorrSignature };
//# sourceMappingURL=schnorrAuth.d.ts.map