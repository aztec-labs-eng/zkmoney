import { sha256ToField } from "@aztec-labs/foundation/crypto/sha256"
import { poseidon2HashWithSeparator } from "@aztec-labs/foundation/crypto/poseidon"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AuthWitness } from "@aztec-labs/stdlib/auth-witness"

/**
 * Domain separators pinned to `alpha_lib::secret_codes`. Each one is
 * `sha256_to_field` of its label; the parity test recomputes them.
 */
export const SECRET_CODE_COMMITMENT_LABEL = "OBSIDION_SECRET_CODE_V1"
export const SECRET_CODE_USE_LABEL = "OBSIDION_SECRET_CODE_USE_V1"
export const SECRET_CODE_SECOND_FACTOR_LABEL = "OBSIDION_SECRET_CODE_2FA_V1"

const commitmentSeparator = sha256ToField([Buffer.from(SECRET_CODE_COMMITMENT_LABEL)])
const useSeparator = sha256ToField([Buffer.from(SECRET_CODE_USE_LABEL)])
const secondFactorSeparator = sha256ToField([Buffer.from(SECRET_CODE_SECOND_FACTOR_LABEL)])

/**
 * The published separator parameter is `number`, because the protocol's separators fit in one.
 * `poseidon2HashWithSeparator` does `new Fr(separator)`, which accepts this field, and the Noir
 * parity test locks the digest.
 */
function poseidon2(inputs: Fr[], separator: Fr): Promise<Fr> {
  return poseidon2HashWithSeparator(inputs, separator as unknown as number)
}

/**
 * One enrolled secret code. The contract stores `commitment` and `salt`; authorization needs
 * `id` and `secret` only, because the salt is read back from the account's private note.
 */
export interface SecretCode {
  readonly id: Fr
  readonly secret: Fr
  readonly salt: Fr
  readonly commitment: Fr
}

/**
 * The field a commitment is taken over. A human password has to be stretched first — Argon2id,
 * with a random salt the client keeps — and the digest passed in here. This step only
 * domain-separates and reduces; it is not a password hash.
 */
export function secretCodeSecretFromBytes(material: Uint8Array): Fr {
  return sha256ToField([Buffer.from("OBSIDION_SECRET_CODE_MATERIAL_V1"), Buffer.from(material)])
}

/** A random field secret for tests. Never a value that left this process. */
export function testSecretCodeSecret(): Fr {
  return Fr.random()
}

/** `poseidon2([secret, salt], SECRET_CODE_COMMITMENT)` — the note the account stores. */
export function computeSecretCodeCommitment(secret: Fr, salt: Fr): Promise<Fr> {
  return poseidon2([secret, salt], commitmentSeparator)
}

/** `poseidon2([secret, messageHash], SECRET_CODE_USE)` — the one-time nullifier. */
export function computeSecretCodeUseNullifier(secret: Fr, messageHash: Fr): Promise<Fr> {
  return poseidon2([secret, messageHash], useSeparator)
}

/** The message a secret code proves for when it is the second factor of a passkey signature. */
export function computeSecondFactorMessageHash(outerHash: Fr): Promise<Fr> {
  return poseidon2([outerHash], secondFactorSeparator)
}

/**
 * A fresh code. `salt` defaults to a random field so two enrollments of one secret differ and a
 * guess at the secret cannot be checked against a commitment without the note.
 */
export async function createSecretCode(
  id: Fr,
  secret: Fr,
  salt: Fr = Fr.random(),
): Promise<SecretCode> {
  return {
    id,
    secret,
    salt,
    commitment: await computeSecretCodeCommitment(secret, salt),
  }
}

/**
 * Witness layout consumed by `load_secret_code_witness`: `[id, secret, expiry]`, looked up by the
 * authwit outer hash. `expiry` is a unix second and becomes the tx's include-by timestamp.
 */
export function secretCodeAuthWitness(
  messageHash: Fr,
  code: Pick<SecretCode, "id" | "secret">,
  expirySeconds: bigint,
): AuthWitness {
  if (expirySeconds <= 0n || expirySeconds > 0xffff_ffff_ffff_ffffn) {
    throw new Error("secretCodeAuthWitness: expiry must be a positive u64 unix second")
  }
  return new AuthWitness(messageHash, [code.id, code.secret, new Fr(expirySeconds)])
}
