import { sha256 } from "@noble/hashes/sha256"
import { bytesToHex } from "@noble/hashes/utils"
import type { Identity } from "./identity.ts"

/**
 * Hex SHA256 of the domain-separated normalized tag — matches
 * `computeTagHash` in `packages/mobile/wallet-mobile/src/backend/xmtp/XmtpRegistryClient.ts`
 * and the `tagHash` schema enforced by `xmtp-registry`.
 */
export function computeTagHash(normalizedTag: string): string {
  const preimage = new TextEncoder().encode("OBSIDION_XMTP_REGISTRY_V1:" + normalizedTag)
  return bytesToHex(sha256(preimage))
}

export interface RegisterXmtpOptions {
  identity: Identity
  registryUrl: string
}

export interface RegisterXmtpResult {
  status: "registered" | "updated"
  id: string
  xmtpAddress: string
  xmtpInboxId?: string
}

/**
 * POST /register against xmtp-registry.
 *
 * Assumes the service is running with `APP_ATTEST_ENABLED=false`. Sends
 * non-empty placeholder strings for `attestation` and `keyId` because the
 * Zod schema requires both fields even in test mode; the server stores them
 * but does not verify them when App Attest is disabled.
 */
export async function registerXmtpIdentity(
  opts: RegisterXmtpOptions,
): Promise<RegisterXmtpResult> {
  const { identity, registryUrl } = opts
  if (!identity.persisted.xmtpInboxId) {
    throw new Error(
      "Cannot register with xmtp-registry: identity has no xmtpInboxId. " +
        "Initialize the XMTP client first.",
    )
  }

  const body = {
    tagHash: computeTagHash(identity.persisted.tag),
    xmtpAddress: identity.persisted.xmtpAddress.toLowerCase(),
    xmtpInboxId: identity.persisted.xmtpInboxId.toLowerCase(),
    attestation: "cli-bypass",
    keyId: "cli-key",
  }

  const url = `${registryUrl.replace(/\/$/, "")}/register`
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })

  if (res.status === 201 || res.status === 200) {
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>
    const status = (json.status as RegisterXmtpResult["status"]) ?? "registered"
    return {
      status,
      id: String(json.id ?? ""),
      xmtpAddress: String(json.xmtpAddress ?? body.xmtpAddress),
      xmtpInboxId:
        json.xmtpInboxId === null || json.xmtpInboxId === undefined
          ? undefined
          : String(json.xmtpInboxId),
    }
  }

  const text = await res.text().catch(() => res.statusText)
  throw new Error(`xmtp-registry POST /register failed (${res.status}): ${text}`)
}

export interface ResolveByTagOptions {
  tag: string
  registryUrl: string
}

export interface ResolveResult {
  xmtpAddress: string
  xmtpInboxId: string | null
}

export async function resolveByTag(opts: ResolveByTagOptions): Promise<ResolveResult | null> {
  const tagHash = computeTagHash(opts.tag)
  const url = `${opts.registryUrl.replace(/\/$/, "")}/resolve/${tagHash}`
  const res = await fetch(url)
  if (res.status === 404) return null
  if (!res.ok) {
    const text = await res.text().catch(() => res.statusText)
    throw new Error(`xmtp-registry GET /resolve failed (${res.status}): ${text}`)
  }
  return (await res.json()) as ResolveResult
}
