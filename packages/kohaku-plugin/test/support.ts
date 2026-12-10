import type { Storage } from "@kohaku-eth/plugins"
import { p256 } from "@noble/curves/p256"
import { createHash, randomBytes } from "node:crypto"
import type { PasskeyAssertionRequest, PasskeyPrompt, ZkMoneyPasskey } from "../src/passkey"

const sha256 = (data: Uint8Array) => new Uint8Array(createHash("sha256").update(data).digest())
const base64url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url")

/** Host storage that counts what the plugin writes. */
export class MeteredStorage implements Storage {
  readonly _brand = "Storage" as const
  readonly data = new Map<string, string>()
  writes = 0
  charsWritten = 0

  async get(key: string) {
    return this.data.get(key) ?? null
  }

  async set(key: string, value: string) {
    this.writes += 1
    this.charsWritten += value.length
    this.data.set(key, value)
  }

  /** Characters held now, keys included. */
  held(): number {
    let chars = 0
    for (const [key, value] of this.data) chars += key.length + value.length
    return chars
  }
}

/**
 * A P-256 key that answers WebAuthn `get` ceremonies the way an authenticator does, with a fixed
 * PRF output: what a host's window prompt returns, without a browser.
 */
export function softwarePasskey(rpId = "wallet.zk.money") {
  const privateKey = randomBytes(32)
  const prf = randomBytes(32)
  const point = p256.getPublicKey(privateKey, false)
  const authenticatorData = new Uint8Array(37)
  authenticatorData.set(sha256(new TextEncoder().encode(rpId)), 0)
  authenticatorData[32] = 0x05
  const requests: PasskeyAssertionRequest[] = []
  const prompt: PasskeyPrompt = async (request) => {
    requests.push(request)
    const clientDataJSON = new TextEncoder().encode(
      `{"type":"webauthn.get","challenge":"${base64url(
        request.challenge,
      )}","origin":"https://${rpId}"}`,
    )
    const signed = new Uint8Array(37 + 32)
    signed.set(authenticatorData, 0)
    signed.set(sha256(clientDataJSON), 37)
    return {
      signatureDer: p256.sign(sha256(signed), privateKey).toDERRawBytes(),
      authenticatorData,
      clientDataJSON,
      ...(request.prf ? { prfFirst: new Uint8Array(prf) } : {}),
    }
  }
  const passkey: ZkMoneyPasskey = {
    credentialId: base64url(randomBytes(16)),
    publicKey: {
      x: `0x${Buffer.from(point.subarray(1, 33)).toString("hex")}`,
      y: `0x${Buffer.from(point.subarray(33)).toString("hex")}`,
    },
    prfSlot: "first",
  }
  return { passkey, prompt, requests, privateKey }
}

export const urlOf = (input: RequestInfo | URL) =>
  typeof input === "string" ? input : input instanceof URL ? input.href : input.url
