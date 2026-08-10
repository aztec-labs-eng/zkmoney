/**
 * PgXSessionStore — X-session credentials + their monotonic replay counter, and the pending OAuth
 * PKCE handshakes. `advanceCounter` is a single atomic compare-and-swap (never a read-then-write)
 * for the same reason the App-Attest store is: it runs in front of an identity-signing op.
 *
 * Expired rows are filtered on read AND swept, so a session cannot be resurrected by a clock skew.
 *
 * The two methods the credential gate reads carry `CredentialStoreUnavailable` on a rejected query,
 * so the gate can answer 503 rather than reporting an outage as a bad credential. The handshake and
 * session-mint methods do not: `/xauth/*` has no verification failure to be confused with.
 */

import type { Pool } from "pg"

import { credentialStoreRead } from "./storeUnavailable.js"

export interface XSessionRecord {
  subject: string
  /** Peppered digest of the verified handle's wire nameHash — the only name /domain/sign will bind this session to. The plaintext handle is deliberately not stored. */
  boundName: Buffer
  publicKey: JsonWebKey
  counter: number
  expiresAt: number
}

export class PgXSessionStore {
  constructor(private readonly pool: Pool) {}

  async createSession(p: {
    sessionId: string
    subject: string
    boundName: Buffer
    publicKey: JsonWebKey
    expiresAtSeconds: number
  }): Promise<void> {
    await this.pool.query(
      `INSERT INTO x_sessions (session_id, subject, bound_name, public_key, expires_at)
       VALUES ($1, $2, $3, $4::jsonb, to_timestamp($5))`,
      [p.sessionId, p.subject, p.boundName, JSON.stringify(p.publicKey), p.expiresAtSeconds],
    )
  }

  /** Unexpired session only — an expired one reads as absent. */
  async getSession(sessionId: string): Promise<XSessionRecord | undefined> {
    const result = await credentialStoreRead("x-session lookup", () =>
      this.pool.query(
        `SELECT subject, bound_name, public_key, counter, expires_at
       FROM x_sessions WHERE session_id = $1 AND expires_at > now()`,
        [sessionId],
      ),
    )
    if (result.rows.length === 0) return undefined
    const row = result.rows[0]
    return {
      subject: row.subject,
      boundName: row.bound_name as Buffer,
      publicKey: row.public_key as JsonWebKey,
      counter: Number(row.counter),
      expiresAt: new Date(row.expires_at).getTime(),
    }
  }

  /**
   * Atomic compare-and-swap: advance only if strictly greater, and only while unexpired.
   * Returns true iff advanced; false means replay, expiry, or no such session.
   */
  async advanceCounter(sessionId: string, counter: number): Promise<boolean> {
    const result = await credentialStoreRead("x-session counter CAS", () =>
      this.pool.query(
        `UPDATE x_sessions SET counter = $2
       WHERE session_id = $1 AND counter < $2 AND expires_at > now()`,
        [sessionId, counter],
      ),
    )
    return (result.rowCount ?? 0) > 0
  }

  async putHandshake(state: string, codeVerifier: string, expiresAtSeconds: number): Promise<void> {
    await this.pool.query(
      `INSERT INTO x_oauth_handshakes (state, code_verifier, expires_at)
       VALUES ($1, $2, to_timestamp($3))`,
      [state, codeVerifier, expiresAtSeconds],
    )
  }

  /** One-shot: the verifier is deleted as it is read, so a state cannot be redeemed twice. */
  async takeHandshake(state: string): Promise<string | undefined> {
    const result = await this.pool.query(
      `DELETE FROM x_oauth_handshakes WHERE state = $1 AND expires_at > now()
       RETURNING code_verifier`,
      [state],
    )
    return result.rows.length > 0 ? (result.rows[0].code_verifier as string) : undefined
  }

  /** Drops expired sessions and handshakes. Safe to call on a timer. */
  async cleanupExpired(): Promise<void> {
    await this.pool.query(`DELETE FROM x_sessions WHERE expires_at <= now()`)
    await this.pool.query(`DELETE FROM x_oauth_handshakes WHERE expires_at <= now()`)
  }
}
