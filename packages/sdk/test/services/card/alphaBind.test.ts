/**
 * The card auth bind of the wallet's alpha account, end to end through the wallet's own code path: the auth
 * providers make the witness, `alphaBindSigner` shapes the proof, and the Card System's verifier
 * (`alphaBindVerifier.ts`, a copy of the file that the Card System repo takes) accepts it.
 *
 * `alphaBindVectors.json` holds one proof of each scheme. Regenerate it, and copy it and the verifier to the
 * Card System repo, with `WRITE_ALPHA_VECTORS=<path to the JSON> pnpm exec vitest run test/services/card/alphaBind.test.ts`.
 */
import { createHash } from "node:crypto"
import { readFileSync, writeFileSync } from "node:fs"
import { loadContractArtifact } from "@aztec-labs/aztec.js/abi"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { getContractInstanceFromInstantiationParams } from "@aztec-labs/stdlib/contract"
import { deriveKeys } from "@aztec-labs/stdlib/keys"
import { p256 } from "@noble/curves/p256"
import { describe, expect, it } from "vitest"
import { deriveAccountSecretKey } from "../../../src/obsidion/alpha/account/accountSecretKey.js"
import { DEFAULT_ACCOUNT_SALT } from "../../../src/obsidion/alpha/account/ObsidionAccountContractManager.js"
import {
  alphaPasskeySet,
  pubkeyHexOf,
} from "../../../src/obsidion/alpha/account/alphaPasskeySet.js"
import type { AlphaAuthProvider } from "../../../src/obsidion/alpha/auth/AlphaAuthProvider.js"
import { EcdsaK256AlphaAuthProvider } from "../../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import {
  WebAuthnAlphaAuthProvider,
  type WebAuthnSignResult,
} from "../../../src/obsidion/alpha/auth/WebAuthnAlphaAuthProvider.js"
import { buildAlphaBindProof } from "../../../src/services/card/alphaBindProof.js"
import { ALPHA_CLASS_SCHEMES, verifyAlphaBind, type AlphaBindProof } from "./alphaBindVerifier.js"

const ARTIFACTS = "../contracts/src/artifacts/target"
const load = (dir: string, file: string) =>
  loadContractArtifact(JSON.parse(readFileSync(`${ARTIFACTS}/${dir}/${file}`, "utf8")))
const MSK = new Fr(0xabc123n)
// A bind field: 31 bytes under the modulus, as `bindFieldOf` makes it.
const FIELD = BigInt(
  `0x${Buffer.concat([
    Buffer.alloc(1),
    createHash("sha256").update("card bind vector").digest().subarray(1),
  ]).toString("hex")}`,
)

const witnessHex = (witness: readonly Fr[]) =>
  witness.map((v) => v.toBuffer().toString("hex")).join("")

type Vector = { scheme: string; account: string; message: string; proof: AlphaBindProof }

/** An authenticator as a browser passkey is: a P-256 key that signs authData || sha256(clientDataJSON). */
function webauthnProvider() {
  const secret = createHash("sha256").update("passkey vector").digest()
  const pub = p256.getPublicKey(secret, false)
  const signFn = async (challenge: Buffer): Promise<WebAuthnSignResult> => {
    const authenticatorData = new Uint8Array(37)
    authenticatorData.set(createHash("sha256").update("zk.money").digest(), 0)
    authenticatorData[32] = 0x05 // user present, user verified
    const clientDataJSON = Buffer.from(
      `{"type":"webauthn.get","challenge":"${challenge.toString(
        "base64url",
      )}","origin":"https://zk.money","crossOrigin":false}`,
    )
    const signed = createHash("sha256")
      .update(authenticatorData)
      .update(createHash("sha256").update(clientDataJSON).digest())
      .digest()
    const signature = p256.sign(signed, secret, { prehash: false, lowS: true }).toCompactRawBytes()
    return { signature, authenticatorData, clientDataJSON }
  }
  return new WebAuthnAlphaAuthProvider(
    Buffer.from(pub.subarray(1, 33)),
    Buffer.from(pub.subarray(33)),
    signFn,
  )
}

async function vectorOf(
  scheme: string,
  artifactFile: [string, string],
  provider: AlphaAuthProvider,
): Promise<Vector> {
  const artifact = load(...artifactFile)
  const set = await alphaPasskeySet([await pubkeyHexOf(provider)])
  const keys = await deriveKeys(deriveAccountSecretKey(MSK))
  const instance = await getContractInstanceFromInstantiationParams(artifact, {
    salt: DEFAULT_ACCOUNT_SALT,
    publicKeys: keys.publicKeys,
    immutablesHash: set.immutablesHash,
  })
  const witness = await provider.createAuthWit(new Fr(FIELD))
  return {
    scheme,
    account: instance.address.toString(),
    message: new Fr(FIELD).toString(),
    proof: {
      accountKind: "alpha",
      classId: instance.currentContractClassId.toString(),
      salt: instance.salt.toString(),
      publicKeys: instance.publicKeys.toString(),
      passkeySet: set.slots.map((s) => s.toString()),
      witness: witnessHex(witness.witness),
    },
  }
}

async function fresh(): Promise<Vector[]> {
  const k256 = new EcdsaK256AlphaAuthProvider(createHash("sha256").update("k256 vector").digest())
  return [
    await vectorOf(
      "webauthn-p256",
      ["alpha_account", "obsidion_alpha_account-ObsidionAccountAlpha.json"],
      webauthnProvider(),
    ),
    await vectorOf(
      "ecdsa-k256",
      ["alpha_account_test", "obsidion_alpha_account_test-ObsidionAccountAlphaTest.json"],
      k256,
    ),
  ]
}

const verify = (v: Vector, over: Partial<Vector> & { proof?: Partial<AlphaBindProof> } = {}) =>
  verifyAlphaBind(over.account ?? v.account, BigInt(over.message ?? v.message), {
    ...v.proof,
    ...over.proof,
  })

describe("the alpha account's card auth bind", () => {
  it("makes proofs that the verifier accepts, for both account classes", async () => {
    const vectors = await fresh()
    expect(vectors.map((v) => ALPHA_CLASS_SCHEMES[v.proof.classId])).toEqual([
      "webauthn-p256",
      "ecdsa-k256",
    ])
    for (const v of vectors) expect(await verify(v)).toBe(true)
    if (process.env.WRITE_ALPHA_VECTORS) {
      writeFileSync(process.env.WRITE_ALPHA_VECTORS, `${JSON.stringify(vectors, null, 2)}\n`)
    }
  }, 60_000)

  it("accepts the committed vectors", async () => {
    const vectors = JSON.parse(
      readFileSync(new URL("./alphaBindVectors.json", import.meta.url), "utf8"),
    ) as Vector[]
    expect(vectors).toHaveLength(2)
    for (const v of vectors) expect(await verify(v)).toBe(true)
  })

  describe.each([0, 1])("vector %i refuses", (index) => {
    const vectorAt = () =>
      (
        JSON.parse(
          readFileSync(new URL("./alphaBindVectors.json", import.meta.url), "utf8"),
        ) as Vector[]
      )[index]!

    it("another account address", async () => {
      expect(await verify(vectorAt(), { account: `0x${"11".repeat(32)}` })).toBe(false)
    })

    it("another message", async () => {
      expect(await verify(vectorAt(), { message: new Fr(FIELD + 1n).toString() })).toBe(false)
    })

    it("another salt, another set of public keys or an unknown class", async () => {
      const v = vectorAt()
      expect(await verify(v, { proof: { salt: new Fr(2n).toString() } })).toBe(false)
      expect(await verify(v, { proof: { classId: new Fr(5n).toString() } })).toBe(false)
      const other = (await deriveKeys(new Fr(9n))).publicKeys.toString()
      expect(await verify(v, { proof: { publicKeys: other } })).toBe(false)
    })

    it("a witness whose signature was changed", async () => {
      const v = vectorAt()
      const at = 64 * 64 // the first byte of the signature: field 64
      const flipped = `${v.proof.witness.slice(0, at)}${v.proof.witness
        .slice(at, at + 64)
        .replace(/.$/, (c) => (c === "0" ? "1" : "0"))}${v.proof.witness.slice(at + 64)}`
      expect(await verify(v, { proof: { witness: flipped } })).toBe(false)
    })

    it("a witness whose key is not in the passkey set", async () => {
      const v = vectorAt()
      // Change the first byte of the key x: the key hash leaves the set, and the signature no longer fits.
      const changed = `${v.proof.witness.slice(0, 62)}7f${v.proof.witness.slice(64)}`
      expect(await verify(v, { proof: { witness: changed } })).toBe(false)
    })

    it("a passkey set that differs from the witness's, or a malformed witness", async () => {
      const v = vectorAt()
      const slots = [...v.proof.passkeySet!]
      slots[1] = new Fr(77n).toString()
      expect(await verify(v, { proof: { passkeySet: slots } })).toBe(false)
      expect(await verify(v, { proof: { witness: "00" } })).toBe(false)
      expect(await verify(v, { proof: { witness: `${v.proof.witness}00` } })).toBe(false)
      expect(await verify(v, { proof: { salt: "nonsense" } })).toBe(false)
    })
  })

  it("builds the proof that the wallet sends, from an account and its provider", async () => {
    const provider = webauthnProvider()
    const [v] = await fresh()
    const set = await alphaPasskeySet([await pubkeyHexOf(provider)])
    const instance = await getContractInstanceFromInstantiationParams(
      load("alpha_account", "obsidion_alpha_account-ObsidionAccountAlpha.json"),
      {
        salt: DEFAULT_ACCOUNT_SALT,
        publicKeys: (await deriveKeys(deriveAccountSecretKey(MSK))).publicKeys,
        immutablesHash: set.immutablesHash,
      },
    )
    const proof = await buildAlphaBindProof(
      {
        getAuthProvider: () => provider,
        getContractInstance: async () => instance,
        getPasskeySet: async () => set,
      },
      FIELD,
    )
    expect(proof.accountKind).toBe("alpha")
    expect(proof.immutablesHash).toBe(set.immutablesHash.toString())
    expect(proof.witness).toHaveLength(500 * 64)
    expect(await verifyAlphaBind(instance.address.toString(), FIELD, proof)).toBe(true)
    expect(instance.address.toString()).toBe(v!.account)
  })

  it("refuses a malformed account", async () => {
    const [v] = await fresh()
    expect(await verify(v!, { account: "0x1234" })).toBe(false)
  })
})
