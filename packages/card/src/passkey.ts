// A WebAuthn-shaped assertion from a software P-256 key, for accounts that have no passkey (dev and e2e).
import { sha256 } from "@noble/hashes/sha256"
import { concat, P256Signer, toBase64Url, type P256PublicKey } from "./p256.js"
import type { PasskeyAssertion, PasskeySigner } from "./auth.js"

const utf8 = (text: string) => new TextEncoder().encode(text)

/** The authenticator data of a WebAuthn assertion: RP id hash, flags (user present), counter. */
export function authenticatorData(rpId: string, counter = 0): Uint8Array {
  const tail = new Uint8Array(5)
  tail[0] = 0x01
  new DataView(tail.buffer).setUint32(1, counter)
  return concat(sha256(utf8(rpId)), tail)
}

/** `sha256(authenticatorData || sha256(clientDataJSON))`, the digest that a passkey signs. */
export function assertionDigest(authData: Uint8Array, clientDataJSON: Uint8Array): Uint8Array {
  return sha256(concat(authData, sha256(clientDataJSON)))
}

export class SoftwarePasskey implements PasskeySigner {
  readonly publicKey: P256PublicKey
  readonly passkeySet: P256PublicKey[]
  private readonly signer: P256Signer

  constructor(
    scalar: bigint,
    private readonly rpId = "localhost",
    private readonly origin = "http://localhost",
  ) {
    this.signer = new P256Signer(scalar)
    this.publicKey = this.signer.publicKey
    this.passkeySet = [this.publicKey]
  }

  async signChallenge(challenge: Uint8Array): Promise<PasskeyAssertion> {
    const clientDataJSON = utf8(
      JSON.stringify({ type: "webauthn.get", challenge: toBase64Url(challenge), origin: this.origin }),
    )
    const authData = authenticatorData(this.rpId)
    return {
      signature: this.signer.signDigest(assertionDigest(authData, clientDataJSON)),
      authenticatorData: authData,
      clientDataJSON,
    }
  }
}
