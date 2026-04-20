/**
 * HTTP client for the xmtp-registry backend.
 *
 * Contract matches `packages/backend/xmtp-registry/` exactly:
 *   - `POST /register` — App-Attest-authenticated write
 *   - `GET  /resolve/:tagHash` — public rate-limited read
 *
 * `tagHash` is computed client-side as:
 *   base64(sha256("OBSIDION_XMTP_REGISTRY_V1:" + normalizedTag))
 * (the server never sees the plaintext tag).
 *
 * `clientDataHash` (App Attest nonce) is computed as:
 *   base64(sha256("OBSIDION_XMTP_REGISTRY_V1:REGISTER:" + tagHash + ":" + xmtpAddress + ":" + (xmtpInboxId ?? "")))
 */

import { sha256 } from "@aztec/foundation/crypto/sha256"

export interface RegisterArgs {
  tagHash: string
  xmtpAddress: string
  xmtpInboxId?: string
  attestation: string
  keyId: string
}

export interface RegisterResponse {
  ok: boolean
  status: "registered" | "updated"
  id: number
  xmtpAddress: string
  xmtpInboxId: string | null
}

export interface ResolveResponse {
  xmtpAddress: string
  xmtpInboxId: string | null
}

export class RegistryConflictError extends Error {
  constructor(
    public readonly code: "TAG_OWNED_ELSEWHERE" | "ATTEST_KEY_ALREADY_BOUND",
    message: string,
  ) {
    super(message)
    this.name = "RegistryConflictError"
  }
}

/**
 * Hash a normalized tag to the 64-char hex form stored in the registry.
 *
 * Uses HEX for the tag hash because the backend's
 * `validation/schemas.ts` enforces `[0-9a-fA-F]{64}` on the wire format.
 * (This is separate from `clientDataHash` which uses base64 to match
 * the iOS App Attest convention — see `deriveRegistrationChallenge`.)
 */
export function computeTagHash(normalizedTag: string): string {
  const preimage = new TextEncoder().encode(
    "OBSIDION_XMTP_REGISTRY_V1:" + normalizedTag,
  )
  const digest = sha256(Buffer.from(preimage))
  return Buffer.from(digest).toString("hex")
}

/**
 * Mirror of the server's `deriveRegistrationChallenge` — both sides must
 * produce byte-identical output for App Attest nonce verification to pass.
 * Returns base64 to match iOS `DCAppAttestService.attestKey` expectations.
 */
export function deriveRegistrationChallenge(args: {
  tagHash: string
  xmtpAddress: string
  xmtpInboxId?: string
}): string {
  const preimage = new TextEncoder().encode(
    "OBSIDION_XMTP_REGISTRY_V1:REGISTER:" +
      `${args.tagHash}:${args.xmtpAddress}:${args.xmtpInboxId ?? ""}`,
  )
  const digest = sha256(Buffer.from(preimage))
  return Buffer.from(digest).toString("base64")
}

export class XmtpRegistryClient {
  constructor(private readonly baseUrl: string) {}

  async register(args: RegisterArgs): Promise<RegisterResponse> {
    const res = await fetch(`${this.baseUrl}/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(args),
    })

    const body = await res
      .json()
      .catch(() => ({ error: res.statusText })) as Record<string, unknown>

    if (res.status === 409) {
      const code = (body.code as string) ?? ""
      if (code === "TAG_OWNED_ELSEWHERE" || code === "ATTEST_KEY_ALREADY_BOUND") {
        throw new RegistryConflictError(
          code,
          (body.error as string) ?? "Registry conflict",
        )
      }
    }

    if (!res.ok) {
      throw new Error(
        `xmtp-registry POST /register failed (${res.status}): ${
          (body.error as string) ?? res.statusText
        }`,
      )
    }
    return body as unknown as RegisterResponse
  }

  /**
   * Resolve a normalized tag to its XMTP identity.
   * Returns null if the tag is not registered (HTTP 404).
   * Throws for any other failure.
   */
  async resolve(normalizedTag: string): Promise<ResolveResponse | null> {
    const tagHash = computeTagHash(normalizedTag)
    const res = await fetch(`${this.baseUrl}/resolve/${tagHash}`)
    if (res.status === 404) return null
    if (!res.ok) {
      const body = await res
        .json()
        .catch(() => ({ error: res.statusText })) as { error?: string }
      throw new Error(
        `xmtp-registry GET /resolve failed (${res.status}): ${
          body.error ?? res.statusText
        }`,
      )
    }
    return (await res.json()) as ResolveResponse
  }
}
