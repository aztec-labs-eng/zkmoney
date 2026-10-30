import { createWebAuthnCredential } from "viem/account-abstraction"
import { hexToBytes } from "viem"
import { p256 } from "@noble/curves/p256"
import { WebAuthnAlphaAuthProvider, type WebAuthnSignResult } from "@obsidion/sdk"
import { LS_ACCOUNT_KEY, PASSKEY_RP_NAME, PASSKEY_USER_NAME } from "./constants"

export interface StoredAccount {
  secretKeyHex: string // Fr.toString() of the master secret
  credentialId: string // base64url
  pubkeyHex: string // 64 bytes (x || y) hex without 0x
}

export function loadStoredAccount(): StoredAccount | null {
  const raw = localStorage.getItem(LS_ACCOUNT_KEY)
  if (!raw) return null
  try {
    return JSON.parse(raw) as StoredAccount
  } catch {
    return null
  }
}

export function saveStoredAccount(acc: StoredAccount): void {
  localStorage.setItem(LS_ACCOUNT_KEY, JSON.stringify(acc))
}

export function clearStoredAccount(): void {
  localStorage.removeItem(LS_ACCOUNT_KEY)
}

function base64UrlToBytes(b64url: string): Uint8Array {
  const b64 = b64url.replace(/-/g, "+").replace(/_/g, "/")
  const pad = b64.length % 4 === 0 ? "" : "=".repeat(4 - (b64.length % 4))
  const bin = atob(b64 + pad)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return bytes
}

export async function createBenchPasskey(secretKeyHex: string): Promise<StoredAccount> {
  const credential = await createWebAuthnCredential({
    user: {
      name: `${PASSKEY_USER_NAME}:${new Date().toISOString().slice(0, 10)}`,
      id: hexToBytes(secretKeyHex as `0x${string}`),
    },
    authenticatorSelection: {
      authenticatorAttachment: "platform",
      userVerification: "required",
      residentKey: "required",
      requireResidentKey: true,
    },
    rp: {
      name: PASSKEY_RP_NAME,
      id: window.location.hostname,
    },
    attestation: "direct",
    pubKeyCredParams: [
      { type: "public-key", alg: -257 },
      { type: "public-key", alg: -7 },
    ],
  } as unknown as Parameters<typeof createWebAuthnCredential>[0])

  // viem's P256Credential.publicKey is 64 bytes (x || y), hex-prefixed.
  const pubkeyHex = credential.publicKey.startsWith("0x")
    ? credential.publicKey.slice(2)
    : credential.publicKey

  return {
    secretKeyHex,
    credentialId: credential.id,
    pubkeyHex,
  }
}

/**
 * signFn adapter for WebAuthnAlphaAuthProvider.
 *
 * The provider calls this with a 32-byte challenge (the messageHash) and
 * expects raw bytes back: signature (64 bytes r||s_low), authenticatorData
 * (37 bytes), clientDataJSON (variable).
 */
function makeSignFn(credentialId: string): (challenge: Buffer) => Promise<WebAuthnSignResult> {
  const credIdBytes = base64UrlToBytes(credentialId)
  return async (challenge: Buffer) => {
    const cred = (await navigator.credentials.get({
      publicKey: {
        challenge: new Uint8Array(challenge),
        allowCredentials: [{ id: credIdBytes, type: "public-key" }],
        userVerification: "required",
        rpId: window.location.hostname,
      },
    })) as PublicKeyCredential

    const resp = cred.response as AuthenticatorAssertionResponse
    const authenticatorData = new Uint8Array(resp.authenticatorData)
    const clientDataJSON = new Uint8Array(resp.clientDataJSON)

    // WebAuthn returns ASN.1 DER signature; convert to 64-byte r||s (low-s).
    const sig = p256.Signature.fromDER(new Uint8Array(resp.signature)).normalizeS()
    const signature = sig.toCompactRawBytes()

    return { signature, authenticatorData, clientDataJSON }
  }
}

export function buildAuthProvider(account: StoredAccount): WebAuthnAlphaAuthProvider {
  const pubkey = Buffer.from(account.pubkeyHex, "hex")
  const signFn = makeSignFn(account.credentialId)
  return new WebAuthnAlphaAuthProvider(pubkey.subarray(0, 32), pubkey.subarray(32, 64), signFn)
}
