/**
 * The request credential the invoice service's gate wants, minted here.
 *
 * The service hashes a per-endpoint preimage and checks an Ed25519 signature over that hash, the
 * tenant, an issue time and a nonce. The preimages and the signed message are mirrored from
 * `packages/backend/invoice-scanner` (src/routes/*.ts, src/auth/TenantKeyVerifier.ts) and both
 * sides are pinned to its `test/fixtures/credentialVectors.json`.
 *
 * The key lives in `chrome.storage.local`, made on first use. Its public half is what an operator
 * registers with the service (`pnpm credential:register`), so the popup shows it.
 */

const NS = "OBSIDION_INVOICE_AUTH_V1"
const MESSAGE_NS = "OBSIDION_INVOICE_CREDENTIAL_V1"
const KEY_STORAGE = "credential.key"

export const INGEST_PREIMAGE = (tenantId: string, messageId: string): string =>
  `${NS}:INGEST:${tenantId}:${messageId}`

export const PAY_PREIMAGE = (
  tenantId: string,
  messageId: string,
  mode: "quote" | "pay",
  value: string,
  currency: string,
  approvedMaxInput: string,
): string => `${NS}:PAY:${mode}:${tenantId}:${messageId}:${value} ${currency}:${approvedMaxInput}`

export const SETTLE_PREIMAGE = (tenantId: string, messageId: string): string =>
  `${NS}:SETTLE:${tenantId}:${messageId}`

export const HANDOFF_PREIMAGE = (tenantId: string, messageId: string): string =>
  `${NS}:HANDOFF:${tenantId}:${messageId}`

export const INTENT_PREIMAGE = (tenantId: string, intentId: string): string =>
  `${NS}:INTENT:${tenantId}:${intentId}`

const ED25519 = { name: "Ed25519" } as const

export interface CredentialKey {
  privateKey: CryptoKey
  /** 32 bytes, base64url: what the service registers. */
  publicKey: string
}

export function toBase64url(bytes: Uint8Array): string {
  let binary = ""
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")
}

export async function clientDataHashOf(preimage: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(preimage)))
}

export function credentialMessage(
  tenantId: string,
  issuedAt: number,
  nonce: string,
  clientDataHash: Uint8Array,
): Uint8Array {
  return new TextEncoder().encode(
    `${MESSAGE_NS} ${tenantId} ${issuedAt} ${nonce} ${hex(clientDataHash)}`,
  )
}

export function newNonce(): string {
  return toBase64url(crypto.getRandomValues(new Uint8Array(16)))
}

/** The header value for one request. */
export async function signCredential(input: {
  key: CredentialKey
  tenantId: string
  preimage: string
  issuedAt?: number
  nonce?: string
}): Promise<string> {
  const issuedAt = input.issuedAt ?? Math.floor(Date.now() / 1000)
  const nonce = input.nonce ?? newNonce()
  const message = credentialMessage(
    input.tenantId,
    issuedAt,
    nonce,
    await clientDataHashOf(input.preimage),
  )
  const signature = new Uint8Array(await crypto.subtle.sign(ED25519, input.key.privateKey, message))
  return `${input.tenantId} ${issuedAt} ${nonce} ${toBase64url(signature)}`
}

export async function importCredentialKey(jwk: JsonWebKey): Promise<CredentialKey> {
  if (jwk.kty !== "OKP" || jwk.crv !== "Ed25519" || !jwk.x) throw new Error("not an Ed25519 key")
  const privateKey = await crypto.subtle.importKey("jwk", jwk, ED25519, true, ["sign"])
  return { privateKey, publicKey: jwk.x }
}

export async function generateCredentialKey(): Promise<{ key: CredentialKey; jwk: JsonWebKey }> {
  const pair = (await crypto.subtle.generateKey(ED25519, true, ["sign", "verify"])) as CryptoKeyPair
  const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey)
  return { key: { privateKey: pair.privateKey, publicKey: jwk.x! }, jwk }
}

/** The stored key, made on first use. */
export async function loadCredentialKey(): Promise<CredentialKey> {
  const stored = await chrome.storage.local.get(KEY_STORAGE)
  const jwk = stored[KEY_STORAGE] as JsonWebKey | undefined
  if (jwk) return importCredentialKey(jwk)
  const made = await generateCredentialKey()
  await chrome.storage.local.set({ [KEY_STORAGE]: made.jwk })
  return made.key
}

export async function credentialPublicKey(): Promise<string> {
  return (await loadCredentialKey()).publicKey
}
