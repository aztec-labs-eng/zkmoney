/**
 * The account a plugin instance acts for. A zk.money account is an Aztec account contract whose
 * address commits to its master secret and a set of P-256 keys, and which verifies a WebAuthn
 * envelope, so any holder of such a key and the master secret can act for it. A zk.money name is
 * optional: an account without one receives on its own deposit addresses, which need no resolver.
 * The plugin takes the source as a parameter, so a wallet can bring a passkey, a key from the Kohaku
 * keystore, or its own signer.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { Keystore } from "@kohaku-eth/plugins"
import { p256 } from "@noble/curves/p256"
import { WebAuthnAlphaAuthProvider, type WebAuthnSignResult } from "@obsidion/sdk"
import { Buffer } from "buffer"

export interface ZkMoneyAccountKeys {
  /** The root every key of the account derives from. */
  masterSecret: Fr
  /** Signs the account's batches with a P-256 key in its passkey set. */
  signer: WebAuthnAlphaAuthProvider
}

export interface ZkMoneyAccountSource {
  /** Opens the account; the plugin calls it once per session. */
  open(): Promise<ZkMoneyAccountKeys>
}

/** zk.money's purpose: `0x7a6b`, "zk". */
export const ZKMONEY_PURPOSE = 31339

/** The browser's `Buffer` polyfill has no `base64url` encoding. */
const base64Url = (bytes: Buffer) =>
  bytes.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")

const sha256 = async (data: Uint8Array) =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", data))

/**
 * An account whose two keys come from the host's keystore under `m/31339'/1'/{index}'`: the P-256
 * signing key at `/0'` and the master secret at `/1'`. It signs WebAuthn envelopes itself with
 * `rpId`, which the account contract does not check. The account is portable with the mnemonic but
 * has no user verification of its own.
 */
export function keystoreAccount(
  keystore: Keystore,
  { index = 0, rpId = "kohaku.zk.money" }: { index?: number; rpId?: string } = {},
): ZkMoneyAccountSource {
  const base = `m/${ZKMONEY_PURPOSE}'/1'/${index}'`
  return {
    async open() {
      const key = BigInt(await keystore.deriveAt(`${base}/0'`)) % p256.CURVE.n
      if (key === 0n) throw new Error(`the keystore derived no P-256 key at ${base}/0'`)
      const point = p256.getPublicKey(key, false)
      const authenticatorData = new Uint8Array(37)
      authenticatorData.set(await sha256(new TextEncoder().encode(rpId)), 0)
      authenticatorData[32] = 0x05
      const sign = async (challenge: Buffer): Promise<WebAuthnSignResult> => {
        const clientDataJSON = new TextEncoder().encode(
          `{"type":"webauthn.get","challenge":"${base64Url(
            challenge,
          )}","origin":"https://${rpId}"}`,
        )
        const signed = new Uint8Array(37 + 32)
        signed.set(authenticatorData, 0)
        signed.set(await sha256(clientDataJSON), 37)
        const signature = p256.sign(await sha256(signed), key, { lowS: true }).toCompactRawBytes()
        return { signature, authenticatorData, clientDataJSON }
      }
      const secret = await keystore.deriveAt(`${base}/1'`)
      return {
        masterSecret: Fr.fromBufferReduce(Buffer.from(secret.slice(2), "hex")),
        signer: new WebAuthnAlphaAuthProvider(
          Buffer.from(point.subarray(1, 33)),
          Buffer.from(point.subarray(33)),
          sign,
        ),
      }
    },
  }
}
