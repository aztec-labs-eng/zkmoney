/**
 * X-session as a `CredentialVerifier` — the browser path. Structurally the mirror of App Attest:
 * an ECDSA P-256 signature over the endpoint's preimage plus a monotonic counter, CAS-advanced
 * before this resolves.
 *
 * The signed message is `sha256(preimage) || u32be(counter)`. The counter has to be INSIDE the
 * signature: without it a captured signature stays valid until something else moves the counter,
 * and the CAS could not tell a replay from a fresh request. This mirrors the signCount Apple
 * embeds in its assertions.
 *
 * The subject comes from the session row, never from the request, and is derived from the X account
 * rather than the session — see 004_x_sessions.sql for why that distinction is the Sybil argument.
 */

import { createHash, createPublicKey, verify as verifySignature } from "crypto"
import type { Request } from "express"

import type { CredentialKind, CredentialVerifier } from "./credential.js"
import type { PgXSessionStore } from "../stores/PgXSessionStore.js"

export const SESSION_HEADER = "x-obsidion-session"
export const SESSION_SIGNATURE_HEADER = "x-obsidion-session-signature"
export const SESSION_COUNTER_HEADER = "x-obsidion-session-counter"

/** `x_` || base64url(sha256(x user id)) — stable per X account, and opaque in logs and the DB. */
export function subjectForXUser(xUserId: string): string {
  return `x_${createHash("sha256").update(xUserId).digest("base64url")}`
}

function signedMessage(clientDataHash: Buffer, counter: number): Buffer {
  const counterBytes = Buffer.alloc(4)
  counterBytes.writeUInt32BE(counter)
  return Buffer.concat([clientDataHash, counterBytes])
}

export class XSessionCredential implements CredentialVerifier {
  readonly kind: CredentialKind = "x-session"

  constructor(private readonly sessions: PgXSessionStore) {}

  claims(req: Request): boolean {
    return Boolean(req.header(SESSION_HEADER))
  }

  async verifyAndConsume(
    req: Request,
    clientDataHash: Buffer,
  ): Promise<{ subject: string; boundName: Buffer }> {
    const sessionId = req.header(SESSION_HEADER)?.trim()
    const signature = req.header(SESSION_SIGNATURE_HEADER)?.trim()
    const counterRaw = req.header(SESSION_COUNTER_HEADER)?.trim()
    if (!sessionId || !signature || !counterRaw) throw new Error("missing x-session credentials")

    const counter = Number(counterRaw)
    if (!Number.isSafeInteger(counter) || counter < 1) throw new Error("invalid session counter")

    const session = await this.sessions.getSession(sessionId)
    if (!session) throw new Error("unknown or expired session")

    const key = createPublicKey({ key: session.publicKey as never, format: "jwk" })
    const ok = verifySignature(
      "sha256",
      signedMessage(clientDataHash, counter),
      { key, dsaEncoding: "ieee-p1363" },
      Buffer.from(signature, "base64url"),
    )
    if (!ok) throw new Error("session signature verification failed")

    // CAS before the handler signs; a stale counter is a replay.
    if (!(await this.sessions.advanceCounter(sessionId, counter))) throw new Error("session replay")
    return { subject: session.subject, boundName: session.boundName }
  }
}
