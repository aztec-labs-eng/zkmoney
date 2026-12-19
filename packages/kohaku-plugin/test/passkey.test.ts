import { p256 } from "@noble/curves/p256"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { createHash } from "node:crypto"
import { describe, expect, it } from "vitest"
import { passkeySigner, rawSignature, unlockMasterSecret } from "../src/passkey"
import { softwarePasskey } from "./support"

const sha256 = (data: Uint8Array) => new Uint8Array(createHash("sha256").update(data).digest())

describe("passkey", () => {
  it("derives the master secret from the PRF slot the wallet bound", async () => {
    const key = softwarePasskey()
    const msk = await unlockMasterSecret(key.prompt, key.passkey)
    expect(msk).toBeInstanceOf(Fr)
    expect(key.requests[0]!.prf).toBeDefined()
    await expect(
      unlockMasterSecret(key.prompt, { ...key.passkey, prfSlot: "second" }),
    ).rejects.toThrow(/no PRF output/)
  })

  it("signs a witness the account contract's WebAuthn check accepts", async () => {
    const key = softwarePasskey()
    const signer = passkeySigner(key.prompt, key.passkey)
    const hash = Fr.random()
    const witness = (await signer.createAuthWit(hash)).witness.map((f) => Number(f.toBigInt()))
    const authenticatorData = Uint8Array.from(witness.slice(128, 165))
    const clientDataJSON = Uint8Array.from(witness.slice(166, 166 + witness[165]!))
    const challenge = Buffer.from(hash.toBuffer()).toString("base64url")
    expect(new TextDecoder().decode(clientDataJSON.slice(36, 36 + challenge.length))).toBe(
      challenge,
    )
    const signed = new Uint8Array(37 + 32)
    signed.set(authenticatorData, 0)
    signed.set(sha256(clientDataJSON), 37)
    const publicKey = p256.getPublicKey(key.privateKey, false)
    expect(p256.verify(Uint8Array.from(witness.slice(64, 128)), sha256(signed), publicKey)).toBe(
      true,
    )
    expect(key.requests.at(-1)!.prf).toBeUndefined()
  })

  it("folds a high-s DER signature to its low-s form", () => {
    const sig = p256.sign(new Uint8Array(32).fill(1), p256.utils.randomPrivateKey(), { lowS: true })
    const high = new p256.Signature(sig.r, p256.CURVE.n - sig.s)
    expect(Buffer.from(rawSignature(high.toDERRawBytes()))).toEqual(
      Buffer.from(sig.toCompactRawBytes()),
    )
  })
})
