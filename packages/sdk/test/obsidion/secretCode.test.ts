import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { sha256ToField } from "@aztec-labs/foundation/crypto/sha256"
import { getContractClassFromArtifact } from "@aztec-labs/stdlib/contract"
import type { NoirCompiledContract } from "@aztec-labs/stdlib/noir"
import { EcdsaK256AlphaAuthProvider } from "../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import {
  SecretCodeAccountContract,
  loadSecretCodeAccountArtifact,
} from "../../src/obsidion/alpha/account/SecretCodeAccountContract.js"
import {
  SECRET_CODE_COMMITMENT_LABEL,
  SECRET_CODE_SECOND_FACTOR_LABEL,
  SECRET_CODE_USE_LABEL,
  computeSecondFactorMessageHash,
  computeSecretCodeCommitment,
  computeSecretCodeUseNullifier,
  secretCodeAuthWitness,
  secretCodeSecretFromBytes,
} from "../../src/obsidion/alpha/account/secretCode.js"

/** Published hashing samples. Pinned to `alpha_lib::secret_codes` (secret 42, salt 7, message 0xabc). */
const VECTORS = JSON.parse(
  readFileSync(
    new URL("../../../../artifacts/secret-code-test-vectors.json", import.meta.url),
    "utf8",
  ),
) as {
  contract: { classId: string }
  separators: {
    commitment: { label: string; sha256ToField: string }
    use: { label: string; sha256ToField: string }
    secondFactor: { label: string; sha256ToField: string }
  }
  sample: {
    secret: string
    salt: string
    commitment: string
    outerHash: string
    useNullifier: string
    secondFactorMessageHash: string
  }
  authWitness: { id: string; secret: string; expiryUnixSeconds: string; fields: string[] }
}

describe("secret code", () => {
  it("pins the commitment, nullifier and second-factor hashes to the published vectors", async () => {
    const secret = Fr.fromString(VECTORS.sample.secret)
    const salt = Fr.fromString(VECTORS.sample.salt)
    const outerHash = Fr.fromString(VECTORS.sample.outerHash)
    expect((await computeSecretCodeCommitment(secret, salt)).toString()).toBe(
      VECTORS.sample.commitment,
    )
    expect((await computeSecretCodeUseNullifier(secret, outerHash)).toString()).toBe(
      VECTORS.sample.useNullifier,
    )
    expect((await computeSecondFactorMessageHash(outerHash)).toString()).toBe(
      VECTORS.sample.secondFactorMessageHash,
    )
  })

  it("uses the same separator labels the contract hashes", () => {
    expect(SECRET_CODE_COMMITMENT_LABEL).toBe(VECTORS.separators.commitment.label)
    expect(SECRET_CODE_USE_LABEL).toBe(VECTORS.separators.use.label)
    expect(SECRET_CODE_SECOND_FACTOR_LABEL).toBe(VECTORS.separators.secondFactor.label)
    expect(sha256ToField([Buffer.from(SECRET_CODE_COMMITMENT_LABEL)]).toString()).toBe(
      VECTORS.separators.commitment.sha256ToField,
    )
    expect(sha256ToField([Buffer.from(SECRET_CODE_USE_LABEL)]).toString()).toBe(
      VECTORS.separators.use.sha256ToField,
    )
    expect(sha256ToField([Buffer.from(SECRET_CODE_SECOND_FACTOR_LABEL)]).toString()).toBe(
      VECTORS.separators.secondFactor.sha256ToField,
    )
  })

  it("binds the commitment to the secret and the salt", async () => {
    const base = await computeSecretCodeCommitment(new Fr(42n), new Fr(7n))
    expect((await computeSecretCodeCommitment(new Fr(43n), new Fr(7n))).equals(base)).toBe(false)
    expect((await computeSecretCodeCommitment(new Fr(42n), new Fr(8n))).equals(base)).toBe(false)
  })

  it("lays the auth witness out as id, secret, expiry under the message it authorizes", () => {
    const message = Fr.fromString(VECTORS.sample.outerHash)
    const witness = secretCodeAuthWitness(
      message,
      {
        id: Fr.fromString(VECTORS.authWitness.id),
        secret: Fr.fromString(VECTORS.authWitness.secret),
      },
      BigInt(VECTORS.authWitness.expiryUnixSeconds),
    )
    expect(witness.requestHash.equals(message)).toBe(true)
    expect(witness.witness.map((field) => field.toString())).toEqual(VECTORS.authWitness.fields)
  })

  it("loads the committed artifact: no constructor, passkey immutables, pinned class id", async () => {
    const json = JSON.parse(
      readFileSync(
        new URL("../../../../artifacts/ObsidionAccountSecretCode.json", import.meta.url),
        "utf8",
      ),
    ) as NoirCompiledContract
    const artifact = loadSecretCodeAccountArtifact(json)
    expect(artifact.name).toBe("ObsidionAccountSecretCode")
    expect(
      artifact.functions.filter((fn) => fn.functionType === "private" && !fn.verificationKey),
    ).toEqual([])
    expect((await getContractClassFromArtifact(artifact)).id.toString()).toBe(
      VECTORS.contract.classId,
    )

    const auth = new EcdsaK256AlphaAuthProvider(new Fr(7n).toBuffer())
    const account = await SecretCodeAccountContract.create(artifact, auth)
    const immutables = await account.getImmutablesHash()
    expect(await account.getInitializationFunctionAndArgs()).toBeUndefined()
    expect(immutables.equals((await auth.getPasskeySet()).immutablesHash)).toBe(true)
  })

  it("reduces stretched password bytes to a stable field", () => {
    const first = secretCodeSecretFromBytes(Buffer.from("not-a-password"))
    const second = secretCodeSecretFromBytes(Buffer.from("not-a-password"))
    const other = secretCodeSecretFromBytes(Buffer.from("not-a-password!"))
    expect(first.equals(second)).toBe(true)
    expect(first.equals(other)).toBe(false)
  })
})
