// @vitest-environment node
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { describe, expect, it } from "vitest"
import {
  MAX_PROOF_LIFETIME_SECONDS,
  signAccountProof,
  verifyAccountProof,
} from "../../../src/engine/card/accountProof"

const account = { secretKey: new Fr(0x1234567890abcdefn), partialAddress: new Fr(0xabcdn) }
const NOW = 1_800_000_000n

describe("account proof", () => {
  it("signs a proof that the server's verifier accepts", async () => {
    const proof = await signAccountProof(account, new Fr(77n), NOW + 300n)
    const verdict = await verifyAccountProof(proof, NOW)
    expect(verdict).toMatchObject({ ok: true, address: proof.address, nonce: proof.nonce })
  })

  it("is refused after its expiry", async () => {
    const proof = await signAccountProof(account, new Fr(1n), NOW + 10n)
    expect(await verifyAccountProof(proof, NOW + 11n)).toEqual({ ok: false, reason: "expired" })
  })

  it("is refused when the expiry is too far ahead", async () => {
    const proof = await signAccountProof(account, new Fr(1n), NOW + MAX_PROOF_LIFETIME_SECONDS + 1n)
    expect(await verifyAccountProof(proof, NOW)).toEqual({ ok: false, reason: "too_far" })
  })

  it("is refused when the nonce or expiry changes after signing", async () => {
    const proof = await signAccountProof(account, new Fr(5n), NOW + 100n)
    const nonce = await verifyAccountProof({ ...proof, nonce: new Fr(6n).toString() }, NOW)
    expect(nonce).toEqual({ ok: false, reason: "bad_signature" })
    const expiry = await verifyAccountProof({ ...proof, expiry: (NOW + 101n).toString() }, NOW)
    expect(expiry).toEqual({ ok: false, reason: "bad_signature" })
  })

  it("is refused for another account's address", async () => {
    const mine = await signAccountProof(account, new Fr(5n), NOW + 100n)
    const other = await signAccountProof(
      { ...account, secretKey: new Fr(9n) },
      new Fr(5n),
      NOW + 100n,
    )
    expect(await verifyAccountProof({ ...mine, address: other.address }, NOW)).toEqual({
      ok: false,
      reason: "bad_signature",
    })
  })

  it("is refused when the signature is malformed", async () => {
    const proof = await signAccountProof(account, new Fr(5n), NOW + 100n)
    expect(await verifyAccountProof({ ...proof, signature: "0x12" }, NOW)).toEqual({
      ok: false,
      reason: "malformed",
    })
  })
})

describe("signed application", () => {
  it("binds the KYC proof hash to the account", async () => {
    const { Schnorr, SchnorrSignature } = await import("@aztec-labs/foundation/crypto/schnorr")
    const { AztecAddress } = await import("@aztec-labs/stdlib/aztec-address")
    const { applicationMessage, signApplication } = await import(
      "../../../src/engine/card/accountProof"
    )
    const signed = await signApplication(account, new Fr(42n))
    const address = Fr.fromHexString(signed.address)
    const point = await AztecAddress.fromFieldUnsafe(address).toAddressPoint()
    const signature = new SchnorrSignature(Buffer.from(signed.signature.slice(2), "hex"))
    const verify = (hash: bigint) =>
      applicationMessage(address, new Fr(hash)).then((m) =>
        new Schnorr().verifySignature(m, point, signature),
      )
    expect(await verify(42n)).toBe(true)
    expect(await verify(43n)).toBe(false)
  })
})
