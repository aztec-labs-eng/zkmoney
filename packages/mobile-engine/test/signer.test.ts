// The account's signer over a software passkey that answers as iOS does.
import { createHash, generateKeyPairSync, sign } from "node:crypto"
import { base64UrlToBytes, bytesToBase64Url, signatureMatchesKey } from "@obsidion/passkey-web"
// The page's `Buffer`: the npm package, which lacks encodings that Node's has.
import { Buffer as PageBuffer } from "buffer/"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { passkeySigner } from "../src/app/signer"
import type { NativeSign } from "../src/platform/host"

const sha256 = (...parts: Uint8Array[]) =>
  createHash("sha256").update(Buffer.concat(parts)).digest()
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex")

const HASH = Buffer.alloc(32, 7)

/** A P-256 key that signs a hash as its WebAuthn challenge. */
function passkey() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" })
  const { x, y } = publicKey.export({ format: "jwk" })
  const sign_: NativeSign = (hash) => {
    const authenticatorData = Buffer.concat([
      sha256(Buffer.from("staging.zk.money")),
      Buffer.from([0x1d, 0, 0, 0, 0]),
    ])
    const clientDataJSON = Buffer.from(
      JSON.stringify({ type: "webauthn.get", challenge: bytesToBase64Url(hash) }),
    )
    return Promise.resolve({
      authenticatorData: hex(authenticatorData),
      clientDataJSON: hex(clientDataJSON),
      signature: hex(
        sign("sha256", Buffer.concat([authenticatorData, sha256(clientDataJSON)]), privateKey),
      ),
    })
  }
  return {
    pubkey: Buffer.concat([base64UrlToBytes(x!), base64UrlToBytes(y!)]),
    sign: sign_,
  }
}

describe("passkey signer", () => {
  // Node's own would hide a call that the page's `Buffer` cannot answer.
  beforeAll(() => vi.stubGlobal("Buffer", PageBuffer))
  afterAll(() => vi.unstubAllGlobals())

  it("gives the account's own signature over the hash", async () => {
    const own = passkey()
    const signed = await passkeySigner(own.sign, own.pubkey, () => {})(HASH)
    const { challenge } = JSON.parse(Buffer.from(signed.clientDataJSON).toString()) as {
      challenge: string
    }
    expect(challenge).toBe(bytesToBase64Url(HASH))
    expect(await signatureMatchesKey(signed, own.pubkey)).toBe(true)
  })

  it("refuses the account's signature over another hash", async () => {
    const own = passkey()
    const other: NativeSign = () => own.sign(Buffer.alloc(32, 8))
    await expect(passkeySigner(other, own.pubkey, () => {})(HASH)).rejects.toMatchObject({
      code: "passkey.unasked",
    })
  })

  it.each([
    { name: "another passkey's signature", sign: passkey().sign, code: "passkey.unasked" },
    { name: "a closed passkey sheet", sign: () => Promise.resolve(undefined), code: "aborted" },
    { name: "a page with no app to ask", sign: undefined, code: "tx.failed" },
    {
      name: "an app that would not ask the passkey",
      sign: () => Promise.reject(new Error("no confirmed payment")),
      code: "tx.failed",
    },
  ])("refuses $name as $code", async ({ sign: asked, code }) => {
    await expect(passkeySigner(asked, passkey().pubkey, () => {})(HASH)).rejects.toMatchObject({
      code,
    })
  })

  it("tells the payment when it asks the app, and when the signature checks out", async () => {
    const own = passkey()
    const heard: string[] = []
    const asking: NativeSign = (hash) => (heard.push("app"), own.sign(hash))
    await passkeySigner(asking, own.pubkey, ({ kind }) => heard.push(kind))(HASH)
    expect(heard).toEqual(["asked", "app", "signed"])
  })

  it("tells the payment nothing more when another passkey signs", async () => {
    const heard: string[] = []
    const signer = passkeySigner(passkey().sign, passkey().pubkey, ({ kind }) => heard.push(kind))
    await expect(signer(HASH)).rejects.toMatchObject({ code: "passkey.unasked" })
    expect(heard).toEqual(["asked"])
  })
})
