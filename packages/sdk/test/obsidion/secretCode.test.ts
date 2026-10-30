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

/** Class id of the committed `artifacts/ObsidionAccountSecretCode.json` (Aztec 6.0.0). */
const SECRET_CODE_ACCOUNT_CLASS_ID =
  "0x05048fa63521a581437202c7f8e182921700950fc23fdbcac44203dfb806539c"

// Pinned to `alpha_lib::secret_codes` (`secret 42, salt 7, message 0xabc`).
const COMMITMENT = "0x0f106671e8bcfa1833518f9f834c9a8c996f1e8b1609ff076a413a1a30ccd556"
const USE_NULLIFIER = "0x02c01285d5d3cf02e14c2a31a3985aa7930e8742d505ecce70e6097632c91d60"
const SECOND_FACTOR = "0x170028e8e9b399bee8c44eac22147fc56c4915295c7b13d53a8203661e92f608"

describe("secret code", () => {
  it("pins the commitment, nullifier and second-factor hashes to the Noir vectors", async () => {
    const secret = new Fr(42n)
    const salt = new Fr(7n)
    const message = new Fr(0xabcn)
    expect((await computeSecretCodeCommitment(secret, salt)).toString()).toBe(COMMITMENT)
    expect((await computeSecretCodeUseNullifier(secret, message)).toString()).toBe(USE_NULLIFIER)
    expect((await computeSecondFactorMessageHash(message)).toString()).toBe(SECOND_FACTOR)
  })

  it("uses the same separator labels the contract hashes", () => {
    expect(sha256ToField([Buffer.from(SECRET_CODE_COMMITMENT_LABEL)]).toString()).toBe(
      "0x0055ab9a6b242845be8bdb9b8e50476bacb6ceb23b024ffa0fc8b385eb20b941",
    )
    expect(sha256ToField([Buffer.from(SECRET_CODE_USE_LABEL)]).toString()).toBe(
      "0x001194bb61cfd39267e18b00a402a79fee42a38d2c7058fc8e46d05d48029c95",
    )
    expect(sha256ToField([Buffer.from(SECRET_CODE_SECOND_FACTOR_LABEL)]).toString()).toBe(
      "0x00dd77bb432f3bd8ae3b061f24f56dc277f20c0c0a8968d5a52cd4d62dd8ad6c",
    )
  })

  it("binds the commitment to the secret and the salt", async () => {
    const base = await computeSecretCodeCommitment(new Fr(42n), new Fr(7n))
    expect((await computeSecretCodeCommitment(new Fr(43n), new Fr(7n))).equals(base)).toBe(false)
    expect((await computeSecretCodeCommitment(new Fr(42n), new Fr(8n))).equals(base)).toBe(false)
  })

  it("lays the auth witness out as id, secret, expiry under the message it authorizes", () => {
    const message = new Fr(5n)
    const witness = secretCodeAuthWitness(
      message,
      { id: new Fr(9n), secret: new Fr(42n) },
      1_800_000_000n,
    )
    expect(witness.requestHash.equals(message)).toBe(true)
    expect(witness.witness.map((field) => field.toBigInt())).toEqual([9n, 42n, 1_800_000_000n])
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
      SECRET_CODE_ACCOUNT_CLASS_ID,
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
