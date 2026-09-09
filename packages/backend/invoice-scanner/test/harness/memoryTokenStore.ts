import type {
  Connection,
  ConnectionSummary,
  SaveConnection,
  TokenStore,
} from "../../src/auth/tokenStore.js"

interface Row extends Connection {
  revokedAt?: Date
  revokedReason?: string
}

/** In-process TokenStore so the service suite needs no Postgres. */
export class MemoryTokenStore implements TokenStore {
  readonly rows = new Map<string, Row>()

  async save(input: SaveConnection): Promise<void> {
    const now = new Date()
    const existing = this.rows.get(input.tenant)
    this.rows.set(input.tenant, {
      ...input,
      connectedAt: existing?.connectedAt ?? now,
      updatedAt: now,
    })
  }

  async get(tenant: string): Promise<Connection | null> {
    const row = this.rows.get(tenant)
    return row && !row.revokedAt ? row : null
  }

  async summary(tenant: string): Promise<ConnectionSummary | null> {
    const row = this.rows.get(tenant)
    return row ? toSummary(row) : null
  }

  async list(): Promise<ConnectionSummary[]> {
    return [...this.rows.values()].map(toSummary)
  }

  async markRevoked(tenant: string, reason: string): Promise<void> {
    const row = this.rows.get(tenant)
    if (!row) return
    this.rows.set(tenant, {
      ...row,
      refreshToken: "",
      revokedAt: new Date(),
      revokedReason: reason,
    })
  }
}

function toSummary(row: Row): ConnectionSummary {
  const { refreshToken: _refreshToken, ...summary } = row
  return summary
}
