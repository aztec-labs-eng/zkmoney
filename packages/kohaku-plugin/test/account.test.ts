import { Fr } from "@aztec-labs/aztec.js/fields"
import { MnemonicKeystore } from "@kohaku-eth/plugins"
import { p256 } from "@noble/curves/p256"
import { createHash } from "node:crypto"
import { describe, expect, it } from "vitest"
import { keystoreAccount, ZKMONEY_PURPOSE } from "../src/account"

const sha256 = (data: Uint8Array) => new Uint8Array(createHash("sha256").update(data).digest())

const keystore = new MnemonicKeystore("test test test test test test test test test test test junk")

describe("keystoreAccount", () => {
  it("signs a witness the account contract's WebAuthn check accepts", async () => {
    const { signer } = await keystoreAccount(keystore).open()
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
    const [x, y] = await signer.getPubkeys()
    const publicKey = Uint8Array.from([4, ...x, ...y])
    expect(p256.verify(Uint8Array.from(witness.slice(64, 128)), sha256(signed), publicKey)).toBe(
      true,
    )
  })

  it("derives one account per index under zk.money's purpose", async () => {
    const paths: string[] = []
    const recording = {
      deriveAt: (path: string) => (paths.push(path), keystore.deriveAt(path)),
    }
    const first = await keystoreAccount(recording).open()
    const again = await keystoreAccount(keystore).open()
    const second = await keystoreAccount(keystore, { index: 1 }).open()
    expect(paths).toEqual([`m/${ZKMONEY_PURPOSE}'/1'/0'/0'`, `m/${ZKMONEY_PURPOSE}'/1'/0'/1'`])
    expect(first.masterSecret.equals(again.masterSecret)).toBe(true)
    expect(first.masterSecret.equals(second.masterSecret)).toBe(false)
    expect((await first.signer.getPubkeys())[0]).toEqual((await again.signer.getPubkeys())[0])
    expect((await first.signer.getPubkeys())[0]).not.toEqual((await second.signer.getPubkeys())[0])
  })
})
