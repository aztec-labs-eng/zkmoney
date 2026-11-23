/**
 * The pot's keys: its address commits to a signing key no one holds, so no member can sign the pot
 * into an interactive handshake and hide a note from the rest. Real Pot artifact; no PXE, no node.
 */
import { readFileSync } from "fs"
import { resolve } from "path"
import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { loadContractArtifact } from "@aztec-labs/stdlib/abi"
import { CompleteAddress, computePartialAddress } from "@aztec-labs/stdlib/contract"
import { derivePublicKeyFromSecretKey, hashPublicKey } from "@aztec-labs/stdlib/keys"
import type { NoirCompiledContract } from "@aztec-labs/stdlib/noir"
import type { GrumpkinScalar } from "@aztec-labs/foundation/curves/grumpkin"
import {
  potAccountKeys,
  potFallbackKey,
  potInstance,
  potSigningKey,
  registerPotKeys,
} from "../../../src/services/pot/potKeys.js"

const POT = loadContractArtifact(
  JSON.parse(
    readFileSync(
      resolve(
        __dirname,
        "../../../../contracts/src/artifacts/target/pot_contract/pot_contract-Pot.json",
      ),
      "utf-8",
    ),
  ) as NoirCompiledContract,
)

// Moving either point moves every pot's address.
const SIGNING_KEY_X = "0x0cac27c6fb77033c11b1686c3f776893e93e0a49722ba3fd50b6b3cc23691d3b"
const FALLBACK_KEY_X = "0x1a544a8ab26e9292751a87134baf5e231c466499dd5d46e34196c0f6a9888081"

const potSecret = new Fr(0x907n)
const pot = potInstance(POT, potSecret)

const committed = async (secret: GrumpkinScalar) =>
  hashPublicKey(await derivePublicKeyFromSecretKey(secret))

describe("pot keys", () => {
  it("commits the pot's address to the fixed signing and fallback keys", async () => {
    const [signing, fallback, instance] = await Promise.all([
      potSigningKey(),
      potFallbackKey(),
      pot,
    ])
    expect(signing.x.toString()).toBe(SIGNING_KEY_X)
    expect(fallback.x.toString()).toBe(FALLBACK_KEY_X)
    expect(instance.publicKeys.mspkMHash).toEqual(await hashPublicKey(signing))
    expect(instance.publicKeys.fbpkMHash).toEqual(await hashPublicKey(fallback))
  })

  it("gives a PXE the pot's privacy secrets and no signing secret", async () => {
    const [keys, instance] = await Promise.all([potAccountKeys(potSecret), pot])
    expect(Object.keys(keys)).not.toContain("masterMessageSigningSecretKey")
    expect(Object.keys(keys)).not.toContain("masterFallbackSecretKey")
    expect(keys.masterMessageSigningPublicKey).toEqual(await potSigningKey())
    expect(keys.masterFallbackPublicKey).toEqual(await potFallbackKey())
    expect(await committed(keys.masterNullifierHidingSecretKey)).toEqual(
      instance.publicKeys.npkMHash,
    )
    expect(await derivePublicKeyFromSecretKey(keys.masterIncomingViewingSecretKey)).toEqual(
      instance.publicKeys.ivpkM,
    )
    expect(await committed(keys.masterOutgoingViewingSecretKey)).toEqual(
      instance.publicKeys.ovpkMHash,
    )
    expect(await committed(keys.masterTaggingSecretKey)).toEqual(instance.publicKeys.tpkMHash)
  })

  it("refuses a registration that derives another address", async () => {
    const other = await potInstance(POT, new Fr(0x908n))
    const registerAccount = async () =>
      CompleteAddress.create(other.address, other.publicKeys, await computePartialAddress(other))
    await expect(registerPotKeys({ registerAccount }, await pot, potSecret)).rejects.toThrow(
      "do not derive its address",
    )
  })
})
