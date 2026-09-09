/**
 * gmail_connections — the durable half of a Gmail connection.
 *
 * The refresh token is sealed on the way in and opened on the way out, so the plaintext exists only
 * inside this process. The encryption key comes from config; a database dump on its own is not a
 * mailbox.
 */

import type { Pool } from "pg"

import { openRefreshToken, sealRefreshToken } from "./tokenCrypto.js"
import type { Connection, ConnectionSummary, SaveConnection, TokenStore } from "./tokenStore.js"

interface Row {
  tenant: string
  mailbox: string
  scopes: string[]
  refresh_token_enc: string | null
  connected_at: Date
  updated_at: Date
  revoked_at: Date | null
  revoked_reason: string | null
}

function toSummary(row: Row): ConnectionSummary {
  return {
    tenant: row.tenant,
    mailbox: row.mailbox,
    scopes: row.scopes,
    connectedAt: row.connected_at,
    updatedAt: row.updated_at,
    ...(row.revoked_at ? { revokedAt: row.revoked_at } : {}),
    ...(row.revoked_reason ? { revokedReason: row.revoked_reason } : {}),
  }
}

export class PgTokenStore implements TokenStore {
  constructor(private readonly pool: Pool, private readonly encryptionKey: Buffer) {}

  async save({ tenant, mailbox, scopes, refreshToken }: SaveConnection): Promise<void> {
    await this.pool.query(
      `INSERT INTO gmail_connections (tenant, mailbox, scopes, refresh_token_enc)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (tenant) DO UPDATE SET
         mailbox = EXCLUDED.mailbox,
         scopes = EXCLUDED.scopes,
         refresh_token_enc = EXCLUDED.refresh_token_enc,
         updated_at = now(),
         revoked_at = NULL,
         revoked_reason = NULL`,
      [tenant, mailbox, scopes, sealRefreshToken(this.encryptionKey, tenant, refreshToken)],
    )
  }

  async get(tenant: string): Promise<Connection | null> {
    const { rows } = await this.pool.query<Row>(
      `SELECT * FROM gmail_connections WHERE tenant = $1 AND refresh_token_enc IS NOT NULL`,
      [tenant],
    )
    const row = rows[0]
    if (!row?.refresh_token_enc) return null
    return {
      tenant: row.tenant,
      mailbox: row.mailbox,
      scopes: row.scopes,
      refreshToken: openRefreshToken(this.encryptionKey, tenant, row.refresh_token_enc),
      connectedAt: row.connected_at,
      updatedAt: row.updated_at,
    }
  }

  async summary(tenant: string): Promise<ConnectionSummary | null> {
    const { rows } = await this.pool.query<Row>(
      `SELECT * FROM gmail_connections WHERE tenant = $1`,
      [tenant],
    )
    return rows[0] ? toSummary(rows[0]) : null
  }

  async list(): Promise<ConnectionSummary[]> {
    const { rows } = await this.pool.query<Row>(`SELECT * FROM gmail_connections ORDER BY tenant`)
    return rows.map(toSummary)
  }

  async markRevoked(tenant: string, reason: string): Promise<void> {
    await this.pool.query(
      `UPDATE gmail_connections
          SET refresh_token_enc = NULL, revoked_at = now(), revoked_reason = $2, updated_at = now()
        WHERE tenant = $1`,
      [tenant, reason],
    )
  }
}
