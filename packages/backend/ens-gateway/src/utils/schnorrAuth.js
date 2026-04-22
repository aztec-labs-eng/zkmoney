/**
 * Schnorr auth utilities for tag registration and updates.
 *
 * Uses @aztec/foundation's Schnorr (backed by BarretenbergSync WASM)
 * with a dedicated domain separator for tag auth.
 */
import { sha256 } from "@noble/hashes/sha2";
import { Schnorr, SchnorrSignature } from "@aztec/foundation/crypto/schnorr";
import { sha512ToGrumpkinScalar } from "@aztec/foundation/crypto/sha512";
import { Fr } from "@aztec/foundation/curves/bn254";
// ── Constants ───────────────────────────────────────────────────────────────────
/**
 * Dedicated domain separator for tag auth — distinct from any Aztec DomainSeparator enum value.
 * ASCII for "OBSITAGA" (Obsidion Tag Auth).
 */
export const TAG_AUTH_SK = 0x4f42534954414741n;
// ── Key derivation ──────────────────────────────────────────────────────────────
export function deriveTagSigningKey(secretKey) {
    return sha512ToGrumpkinScalar([secretKey, new Fr(TAG_AUTH_SK)]);
}
// ── Message construction ────────────────────────────────────────────────────────
export function computeRegisterMessage(tag, l2Address, taggingPublicKey) {
    const preimage = `OBSIDION_TAG_AUTH_V1:REGISTER:${tag}:${l2Address.toLowerCase()}:${taggingPublicKey.toLowerCase()}`;
    return Buffer.from(sha256(Buffer.from(preimage, "utf-8")));
}
// TODO: include expiry
export function computeUpdateMessage(oldTag, newTag, l2Address) {
    const preimage = `OBSIDION_TAG_AUTH_V1:UPDATE:${oldTag}:${newTag}:${l2Address.toLowerCase()}`;
    return Buffer.from(sha256(Buffer.from(preimage, "utf-8")));
}
// ── Signature verification ──────────────────────────────────────────────────────
// Can we use a raw TS Schnorr implementation?
const schnorr = new Schnorr();
export async function verifyTagSignature(msg, pubKey, sig) {
    return schnorr.verifySignature(msg, pubKey, sig);
}
// ── Warmup ──────────────────────────────────────────────────────────────────────
/**
 * Call once on server start to avoid cold-start latency on first request.
 */
export async function warmupBarretenberg() {
    const dummyKey = deriveTagSigningKey(Fr.ZERO);
    await schnorr.computePublicKey(dummyKey);
}
// Re-export for direct use in routes and tests
export { Schnorr, SchnorrSignature };
//# sourceMappingURL=schnorrAuth.js.map