import { Schnorr } from "@aztec/foundation/crypto/schnorr"
import { sha512ToGrumpkinScalar } from "@aztec/foundation/crypto/sha512"
import { Fr } from "@aztec/foundation/curves/bn254"
import { Grumpkin } from "@aztec/foundation/crypto/grumpkin"
import { DomainSeparator } from "@aztec/constants"
import { sha256 } from "@noble/hashes/sha256"
import type { Identity } from "./identity.ts"

/**
 * Canonical preimage for the ENS gateway register-tag Schnorr signature.
 * Mirrors `computeRegisterMessage` in
 * `packages/backend/ens-gateway/src/utils/schnorrAuth.ts`.
 */
export function computeRegisterMessage(
  tag: string,
  l2Address: string,
  taggingPublicKey: string,
): Buffer {
  const preimage = `OBSIDION_TAG_AUTH_V1:REGISTER:${tag}:${l2Address.toLowerCase()}:${taggingPublicKey.toLowerCase()}`
  return Buffer.from(sha256(Buffer.from(preimage, "utf-8")))
}

export interface RegisterTagOptions {
  identity: Identity
  l2Address: string
  rollupId: string
  gatewayUrl: string
}

export interface RegisterTagResult {
  status: "registered" | "already-registered"
  body: unknown
}

/**
 * Build a Schnorr signature over the canonical register-tag message using the
 * identity's tagging secret key (same key derivation as sender-discovery).
 */
async function signRegisterMessage(
  identity: Identity,
  l2Address: string,
): Promise<{ signatureHex: string; pubKeyHex: string }> {
  const signingKey = sha512ToGrumpkinScalar([identity.secretFr, DomainSeparator.TSK_M])
  const pubKey = await Grumpkin.mul(Grumpkin.generator, signingKey)
  const pubKeyHex = pubKey.toString()

  if (pubKeyHex !== identity.persisted.taggingPublicKey) {
    throw new Error(
      `Internal: re-derived taggingPublicKey ${pubKeyHex} does not match persisted ${identity.persisted.taggingPublicKey}`,
    )
  }

  const msg = computeRegisterMessage(identity.persisted.tag, l2Address, pubKeyHex)
  const schnorr = new Schnorr()
  const sig = await schnorr.constructSignature(msg, signingKey)
  return { signatureHex: "0x" + sig.toBuffer().toString("hex"), pubKeyHex }
}

/**
 * POST /register-tag against ens-gateway. Idempotent: 409 ("tag already taken"
 * or "account already has a tag") is treated as success.
 *
 * Assumes the gateway is running with `APP_ATTEST_ENABLED=false`. App Attest
 * assertions are not produced by this client.
 */
export async function registerTag(opts: RegisterTagOptions): Promise<RegisterTagResult> {
  const { signatureHex, pubKeyHex } = await signRegisterMessage(opts.identity, opts.l2Address)

  const body = {
    tag: opts.identity.persisted.tag,
    l2Address: opts.l2Address.toLowerCase(),
    taggingPublicKey: pubKeyHex,
    rollupId: opts.rollupId,
    signature: signatureHex,
  }

  const url = `${opts.gatewayUrl.replace(/\/$/, "")}/register-tag`
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })

  if (res.status === 201) {
    return { status: "registered", body: await res.json().catch(() => ({})) }
  }
  if (res.status === 409) {
    return { status: "already-registered", body: await res.json().catch(() => ({})) }
  }

  const errBody = await res.text().catch(() => res.statusText)
  throw new Error(`ens-gateway /register-tag failed (${res.status}): ${errBody}`)
}

export interface ResolveTagOptions {
  tag: string
  gatewayUrl: string
}

export interface ResolveTagResult {
  l2Address: string
  taggingPublicKey: string
  rollupId: string
}

export async function resolveTag(opts: ResolveTagOptions): Promise<ResolveTagResult | null> {
  const url = `${opts.gatewayUrl.replace(/\/$/, "")}/resolve/${encodeURIComponent(opts.tag)}`
  const res = await fetch(url)
  if (res.status === 404) return null
  if (!res.ok) {
    const errBody = await res.text().catch(() => res.statusText)
    throw new Error(`ens-gateway /resolve failed (${res.status}): ${errBody}`)
  }
  return (await res.json()) as ResolveTagResult
}
