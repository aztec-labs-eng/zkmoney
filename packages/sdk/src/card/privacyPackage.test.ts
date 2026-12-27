import { expect, it } from "vitest"
import { createHash } from "node:crypto"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { GrumpkinScalar } from "@aztec-labs/foundation/curves/grumpkin"
import { PublicKey } from "@aztec-labs/stdlib/keys"
import { SerializableContractInstancePreimage } from "@aztec-labs/stdlib/contract"
import { encodeCardPrivacyPackage, type CardPrivacyPackageKeys } from "./privacyPackage.js"

const { default: fixture } = await import("./fixtures/privacy-package-v1.json", {
  with: { type: "json" },
})
const bytes = Buffer.from(fixture.bytesBase64, "base64")
const approved = {
  ...SerializableContractInstancePreimage.fromBuffer(bytes.subarray(289)),
  address: AztecAddress.fromStringUnsafe(fixture.expected.address),
}
function keys(): CardPrivacyPackageKeys {
  return {
    masterNullifierHidingSecretKey: new GrumpkinScalar(1n),
    masterIncomingViewingSecretKey: new GrumpkinScalar(2n),
    masterOutgoingViewingSecretKey: new GrumpkinScalar(3n),
    masterTaggingSecretKey: new GrumpkinScalar(4n),
    masterMessageSigningPublicKey: PublicKey.fromBuffer(bytes.subarray(129, 193)),
    masterFallbackPublicKey: PublicKey.fromBuffer(bytes.subarray(193, 257)),
  }
}

it("produces the shared 674-byte service vector through pinned serializers", async () => {
  const produced = await encodeCardPrivacyPackage(keys(), approved)
  expect(produced).toEqual(bytes)
  expect(createHash("sha256").update(produced).digest("hex")).toBe(fixture.sha256)
  expect(produced.length).toBe(674)
  expect(produced[0]).toBe(1)
  for (const field of fixture.fields)
    expect(produced.subarray(field.offset, field.offset + field.length).toString("hex")).toBe(
      field.hex,
    )
  produced.fill(0)
  expect(await encodeCardPrivacyPackage(keys(), approved)).toEqual(bytes)
})

it("selects only the four private scalars and two public points", async () => {
  const selected = keys()
  for (const name of [
    "root",
    "masterSecret",
    "masterMessageSigningSecretKey",
    "masterFallbackSecretKey",
  ])
    Object.defineProperty(selected, name, {
      get() {
        throw new Error("Excluded secret accessed")
      },
    })
  expect(await encodeCardPrivacyPackage(selected, approved)).toEqual(bytes)
})

it.each([
  "masterNullifierHidingSecretKey",
  "masterIncomingViewingSecretKey",
  "masterOutgoingViewingSecretKey",
  "masterTaggingSecretKey",
] as const)("rejects a mismatched or zero %s", async (field) => {
  for (const value of [0n, 9n])
    await expect(
      encodeCardPrivacyPackage({ ...keys(), [field]: new GrumpkinScalar(value) }, approved),
    ).rejects.toThrow("card_privacy_package_invalid")
})

it.each(["masterMessageSigningPublicKey", "masterFallbackPublicKey"] as const)(
  "rejects an invalid or mismatched %s",
  async (field) => {
    for (const value of [
      PublicKey.INFINITY,
      new PublicKey(new Fr(1), new Fr(1)),
      approved.publicKeys.ivpkM,
    ])
      await expect(
        encodeCardPrivacyPackage({ ...keys(), [field]: value }, approved),
      ).rejects.toThrow("card_privacy_package_invalid")
  },
)

it.each([
  { address: AztecAddress.fromNumberUnsafe(99) },
  { originalContractClassId: new Fr(99) },
  { immutablesHash: new Fr(99) },
  { salt: new Fr(99) },
])("rejects an inconsistent approved instance: %s", async (change) => {
  await expect(encodeCardPrivacyPackage(keys(), { ...approved, ...change })).rejects.toThrow(
    "card_privacy_package_invalid",
  )
})
