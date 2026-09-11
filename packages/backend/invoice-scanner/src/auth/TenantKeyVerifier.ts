/**
 * The request credential: an Ed25519 signature under the tenant's registered key.
 *
 * Header: `x-obsidion-invoice-signature: <tenantId> <issuedAt> <nonce> <base64url signature>`.
 * The signature is over `credentialMessage`, which binds the gate's clientDataHash (sha256 of the
 * endpoint's preimage) to the tenant, an issue time and a nonce. The hash is what keeps a credential
 * on the endpoint it was minted for; the time and the nonce are the replay bound: issued within
 * `CREDENTIAL_WINDOW_SECONDS` of now, and the nonce spent once per tenant.
 *
 * The mail extension mirrors the message format in `packages/mail-extension/src/pay/credential.ts`;
 * both are pinned to `test/fixtures/credentialVectors.json`.
 */

import {
  createHash,
  createPrivateKey,
  createPublicKey,
  sign,
  verify,
  type KeyObject,
} from "node:crypto"
import type { Request } from "express"

import {
  CREDENTIAL_HEADERS,
  CredentialNotRegistered,
  type TenantCredentialVerifier,
} from "../routes/gate.js"
import type { PgInvoiceStore } from "../store/PgInvoiceStore.js"

export const CREDENTIAL_HEADER = CREDENTIAL_HEADERS[0]
export const CREDENTIAL_WINDOW_SECONDS = 300
const MESSAGE_NS = "OBSIDION_INVOICE_CREDENTIAL_V1"
const NONCE_RE = /^[A-Za-z0-9_-]{16,64}$/

export interface CredentialHeader {
  tenantId: string
  issuedAt: number
  nonce: string
  /** base64url, 64 bytes. */
  signature: string
}

/** The bytes signed. One line of text, so both sides can print what they signed. */
export function credentialMessage(
  tenantId: string,
  issuedAt: number,
  nonce: string,
  clientDataHash: Buffer,
): Buffer {
  return Buffer.from(
    `${MESSAGE_NS} ${tenantId} ${issuedAt} ${nonce} ${clientDataHash.toString("hex")}`,
    "utf8",
  )
}

export function clientDataHashOf(preimage: string): Buffer {
  return createHash("sha256").update(preimage).digest()
}

export function parseCredentialHeader(value: string | undefined): CredentialHeader | null {
  const parts = (value ?? "").trim().split(/\s+/)
  if (parts.length !== 4) return null
  const [tenantId, issuedAtText, nonce, signature] = parts as [string, string, string, string]
  if (!tenantId || !/^\d{1,12}$/.test(issuedAtText) || !NONCE_RE.test(nonce)) return null
  if (!/^[A-Za-z0-9_-]{86}$/.test(signature)) return null
  return { tenantId, issuedAt: Number(issuedAtText), nonce, signature }
}

export function formatCredentialHeader(h: CredentialHeader): string {
  return `${h.tenantId} ${h.issuedAt} ${h.nonce} ${h.signature}`
}

/** A registered key is 32 raw bytes, base64url. Throws on anything else. */
export function publicKeyFromBase64url(encoded: string): KeyObject {
  const raw = Buffer.from(encoded, "base64url")
  if (raw.length !== 32 || raw.toString("base64url") !== encoded) {
    throw new Error("public key must be 32 bytes, base64url")
  }
  return createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: encoded }, format: "jwk" })
}

export function privateKeyFromSeed(seed: Buffer): KeyObject {
  if (seed.length !== 32) throw new Error("seed must be 32 bytes")
  const pkcs8 = Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed])
  return createPrivateKey({ key: pkcs8, format: "der", type: "pkcs8" })
}

export function publicKeyToBase64url(key: KeyObject): string {
  const jwk = createPublicKey(key).export({ format: "jwk" }) as { x?: string }
  if (!jwk.x) throw new Error("not an Ed25519 key")
  return jwk.x
}

/** Mints the header a caller sends. The node-side twin of the extension's `signCredential`. */
export function signCredential(input: {
  privateKey: KeyObject
  tenantId: string
  preimage: string
  issuedAt: number
  nonce: string
}): string {
  const message = credentialMessage(
    input.tenantId,
    input.issuedAt,
    input.nonce,
    clientDataHashOf(input.preimage),
  )
  return formatCredentialHeader({
    tenantId: input.tenantId,
    issuedAt: input.issuedAt,
    nonce: input.nonce,
    signature: sign(null, message, input.privateKey).toString("base64url"),
  })
}

export type CredentialStore = Pick<PgInvoiceStore, "credentialPublicKey" | "consumeCredentialNonce">

export class TenantKeyVerifier implements TenantCredentialVerifier {
  readonly kind = "tenant-key"

  constructor(
    private readonly store: CredentialStore,
    private readonly now: () => number = () => Date.now(),
  ) {}

  claims(req: Request): boolean {
    return typeof req.header(CREDENTIAL_HEADER) === "string"
  }

  async verifyAndConsume(req: Request, clientDataHash: Buffer): Promise<{ subject: string }> {
    const header = parseCredentialHeader(req.header(CREDENTIAL_HEADER))
    if (!header) throw new Error("malformed credential header")

    const nowSec = Math.floor(this.now() / 1000)
    if (Math.abs(nowSec - header.issuedAt) > CREDENTIAL_WINDOW_SECONDS) {
      throw new Error("credential outside its time window")
    }

    const registered = await this.store.credentialPublicKey(header.tenantId)
    if (!registered) throw new CredentialNotRegistered(header.tenantId)

    const message = credentialMessage(
      header.tenantId,
      header.issuedAt,
      header.nonce,
      clientDataHash,
    )
    const ok = verify(
      null,
      message,
      publicKeyFromBase64url(registered),
      Buffer.from(header.signature, "base64url"),
    )
    if (!ok) throw new Error("signature does not verify")

    // Spent last: a nonce burned by a request that failed to verify would let a forger deny service.
    const expiresAt = new Date((header.issuedAt + 2 * CREDENTIAL_WINDOW_SECONDS) * 1000)
    const fresh = await this.store.consumeCredentialNonce(header.tenantId, header.nonce, expiresAt)
    if (!fresh) throw new Error("credential replayed")

    return { subject: header.tenantId }
  }
}
