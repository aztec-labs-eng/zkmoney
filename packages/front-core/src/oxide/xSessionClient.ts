/**
 * X sign-in for the browser: the counterpart to iOS App Attest. Acquires a session credential from
 * account-service's `/xauth` routes and signs gated requests with it.
 *
 * The session key pair is generated NON-EXTRACTABLE, so the credential cannot be exfiltrated by
 * script on the origin — only used. Nothing is persisted: the session covers one onboarding burst
 * and is dropped, so a wallet never carries a live link to a social account (see
 * `SessionCredentialProvider`). That also means a reload mid-onboarding costs a fresh sign-in, which
 * is why the server TTL is sized to outlive a retry rather than the tab.
 */

import type { SessionCredentialProvider } from "./accountServiceClient"

/** Matches the server's `x-obsidion-session*` header names. */
const SESSION_HEADER = "x-obsidion-session"
const SESSION_SIGNATURE_HEADER = "x-obsidion-session-signature"
const SESSION_COUNTER_HEADER = "x-obsidion-session-counter"

export interface XSignInStart {
  authorizeUrl: string
  state: string
  expiresInSeconds: number
}

interface SessionResponse {
  sessionId: string
  subject: string
  /** Server-verified X handle (lowercased) — the only tag /domain/sign will bind this session to. */
  handle: string
  expiresInSeconds: number
}

function toBase64Url(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  let binary = ""
  for (const byte of view) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

/** A server refusal, carrying its machine-readable reason (e.g. "x_account_too_young") for UI copy. */
export class XSignInError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly reason?: string,
  ) {
    super(message)
    this.name = "XSignInError"
  }
}

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
  })
  if (!response.ok) {
    const detail = (await response.json().catch(() => ({}))) as { error?: unknown; reason?: unknown }
    throw new XSignInError(
      `x sign-in ${response.status}: ${String(detail.error ?? response.statusText)}`,
      response.status,
      typeof detail.reason === "string" ? detail.reason : undefined,
    )
  }
  return (await response.json()) as T
}

/** Begin sign-in: returns the URL to send the user to, plus the state to match on return. */
export async function startXSignIn(accountServiceUrl: string): Promise<XSignInStart> {
  return postJson<XSignInStart>(`${accountServiceUrl.replace(/\/$/, "")}/xauth/start`, {})
}

/**
 * Redeem an authorization code for a session credential. The key pair is minted here so the private
 * half never leaves this object.
 */
export async function createXSession(
  accountServiceUrl: string,
  p: { code: string; state: string },
): Promise<XSessionCredential> {
  const keyPair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, [
    "sign",
  ])
  const publicJwk = (await crypto.subtle.exportKey("jwk", keyPair.publicKey)) as JsonWebKey
  const session = await postJson<SessionResponse>(
    `${accountServiceUrl.replace(/\/$/, "")}/xauth/session`,
    {
      code: p.code,
      state: p.state,
      // Only the coordinates: the server rejects anything carrying a private component.
      publicKey: { kty: publicJwk.kty, crv: publicJwk.crv, x: publicJwk.x, y: publicJwk.y },
    },
  )
  return new XSessionCredential(session, keyPair.privateKey)
}

export class XSessionCredential implements SessionCredentialProvider {
  /** Monotonic per-session; the server CAS-advances it, so a replayed value is refused. */
  private counter = 0
  private readonly expiresAt: number

  constructor(
    private readonly session: SessionResponse,
    private readonly privateKey: CryptoKey,
  ) {
    this.expiresAt = Date.now() + session.expiresInSeconds * 1000
  }

  get subject(): string {
    return this.session.subject
  }

  /** The server-verified X handle this session may claim. */
  get handle(): string {
    return this.session.handle
  }

  /** Whether the session is still live. Checked before a burst so failure is a prompt, not a 401. */
  get valid(): boolean {
    return Date.now() < this.expiresAt
  }

  async authorize(clientDataHash: Uint8Array): Promise<Record<string, string>> {
    const counter = ++this.counter
    // The counter is INSIDE the signature: without it a captured signature would stay valid until
    // something else moved the counter, and the server's CAS could not tell a replay from a retry.
    const message = new Uint8Array(clientDataHash.length + 4)
    message.set(clientDataHash, 0)
    new DataView(message.buffer).setUint32(clientDataHash.length, counter, false)

    const signature = await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      this.privateKey,
      message as unknown as BufferSource,
    )
    return {
      [SESSION_HEADER]: this.session.sessionId,
      [SESSION_SIGNATURE_HEADER]: toBase64Url(signature),
      [SESSION_COUNTER_HEADER]: String(counter),
    }
  }
}
