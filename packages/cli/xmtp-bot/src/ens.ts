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
 * `packages/backend/ens-gateway/src/utils/schnorrAuth.ts` — kept byte-exact.
 * v1 preimage now includes `xmtpAddress` (XMTP identity consolidation plan,
 * Unit 1): `OBSIDION_TAG_AUTH_V1:REGISTER:<tag>:<l2>:<pk>:<xmtpAddress>`.
 */
export function computeRegisterMessage(
  tag: string,
  l2Address: string,
  taggingPublicKey: string,
  xmtpAddress: string,
): Buffer {
  const preimage = `OBSIDION_TAG_AUTH_V1:REGISTER:${tag}:${l2Address.toLowerCase()}:${taggingPublicKey.toLowerCase()}:${xmtpAddress.toLowerCase()}`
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
 * identity's tagging secret key.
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

  const msg = computeRegisterMessage(
    identity.persisted.tag,
    l2Address,
    pubKeyHex,
    identity.persisted.xmtpAddress,
  )
  const schnorr = new Schnorr()
  // v5 Schnorr signs over a 32-byte field element; the tag message is a
  // SHA-256 digest reduced into the field (matches the gateway's verify).
  const sig = await schnorr.constructSignature(Fr.fromBufferReduce(msg), signingKey)
  return { signatureHex: "0x" + sig.toBuffer().toString("hex"), pubKeyHex }
}

/**
 * POST /register-tag against ens-gateway. Idempotent: 409 ("tag already taken"
 * or "account already has a tag" or "xmtp address owned elsewhere") is treated
 * as success so repeat registrations from the same identity no-op.
 *
 * Assumes the gateway is running with `APP_ATTEST_ENABLED=false`. App Attest
 * assertions are not produced by this client.
 *
 * Requires a valid `xmtpAddress` on the identity. The XMTP client bootstrap
 * should run before registration so the address is registered with XMTP, but
 * the gateway does not need the resulting inbox ID.
 */
export async function registerTag(opts: RegisterTagOptions): Promise<RegisterTagResult> {
  const { signatureHex, pubKeyHex } = await signRegisterMessage(opts.identity, opts.l2Address)

  const body: Record<string, unknown> = {
    tag: opts.identity.persisted.tag,
    l2Address: opts.l2Address.toLowerCase(),
    taggingPublicKey: pubKeyHex,
    rollupId: opts.rollupId,
    signature: signatureHex,
    xmtpAddress: opts.identity.persisted.xmtpAddress,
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
  rollupId: string
  gatewayUrl: string
}

export interface ResolveTagResult {
  l2Address: string
  taggingPublicKey: string
  rollupId: string
  /** Populated after the XMTP consolidation migration — null for legacy rows. */
  xmtpAddress: string | null
}

/**
 * Resolve a tag via ens-gateway `/resolve-l2/:tag?rollup=...`. Returns null
 * for 404 (unknown tag); throws on other non-2xx responses.
 */
export async function resolveTag(opts: ResolveTagOptions): Promise<ResolveTagResult | null> {
  const url =
    `${opts.gatewayUrl.replace(/\/$/, "")}/resolve-l2/${encodeURIComponent(opts.tag)}` +
    `?rollup=${encodeURIComponent(opts.rollupId)}`
  const res = await fetch(url)
  if (res.status === 404) return null
  if (!res.ok) {
    const errBody = await res.text().catch(() => res.statusText)
    throw new Error(`ens-gateway /resolve-l2 failed (${res.status}): ${errBody}`)
  }
  const json = (await res.json()) as {
    l2Address: string
    taggingPublicKey: string
    rollupId: string
    xmtpAddress?: string | null
  }
  return {
    l2Address: json.l2Address,
    taggingPublicKey: json.taggingPublicKey,
    rollupId: json.rollupId,
    xmtpAddress: json.xmtpAddress ?? null,
  }
}
