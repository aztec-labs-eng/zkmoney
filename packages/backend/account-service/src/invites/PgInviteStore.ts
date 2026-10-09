import { randomBytes } from "crypto"
import type { Pool } from "pg"

import { HttpError } from "../httpError.js"

/** The campaign's code format, so codes copied from it stay valid. */
const ALPHABET = "bcdfghjkmnpqrstvwxz23456789"
const LENGTH = 7
export const INVITE_CODE = new RegExp(`^[${ALPHABET}]{${LENGTH}}$`)

// 243 is the largest multiple of 27 below 256; rejecting bytes above it keeps the draw uniform.
const UNIFORM_BELOW = 243
const MAX_DRAWS = 8

export function drawInviteCode(): string {
  let code = ""
  while (code.length < LENGTH) {
    for (const byte of randomBytes(16)) {
      if (byte < UNIFORM_BELOW && code.length < LENGTH) code += ALPHABET[byte % ALPHABET.length]
    }
  }
  return code
}

export class PgInviteStore {
  constructor(private readonly pool: Pool, private readonly draw = drawInviteCode) {}

  /** The subject's code, created on first call. An empty result is a collision or a concurrent
   * create; the next statement sees either. */
  async codeFor(subject: string): Promise<string> {
    for (let i = 0; i < MAX_DRAWS; i++) {
      const { rows } = await this.pool.query<{ code: string }>(
        `WITH created AS (
           INSERT INTO invite_codes (code, subject) VALUES ($2, $1) ON CONFLICT DO NOTHING RETURNING code
         )
         SELECT code FROM created UNION ALL SELECT code FROM invite_codes WHERE subject = $1`,
        [subject, this.draw()],
      )
      if (rows[0]) return rows[0].code
    }
    throw new Error("invite code draws exhausted")
  }

  async attribute(subject: string, code: string): Promise<boolean> {
    const { rows } = await this.pool.query<{ subject: string }>(
      `SELECT subject FROM invite_codes WHERE code = $1`,
      [code],
    )
    const inviter = rows[0]?.subject
    if (!inviter) throw new HttpError(404, "invite_code_unknown")
    if (inviter === subject) throw new HttpError(403, "self_referral")
    const inserted = await this.pool.query(
      `INSERT INTO referrals (invited_subject, code, inviter_subject) VALUES ($1, $2, $3)
       ON CONFLICT DO NOTHING`,
      [subject, code, inviter],
    )
    return (inserted.rowCount ?? 0) > 0
  }

  async statusFor(inviter: string): Promise<{ pending: number; credited: number }> {
    const { rows } = await this.pool.query<{ pending: number; credited: number }>(
      `SELECT count(*) FILTER (WHERE credited_at IS NULL)::int AS pending,
              count(*) FILTER (WHERE credited_at IS NOT NULL)::int AS credited
         FROM referrals WHERE inviter_subject = $1`,
      [inviter],
    )
    return rows[0]!
  }
}
