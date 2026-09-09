/**
 * The per-tenant Gmail connection record.
 *
 * `refreshToken` is plaintext in memory only — an implementation encrypts it before it touches
 * storage. Access tokens are never persisted: they live an hour and the service caches them in
 * process.
 */

export interface Connection {
  tenant: string
  mailbox: string
  scopes: string[]
  refreshToken: string
  connectedAt: Date
  updatedAt: Date
}

/** Everything an operator may see. Carries no credential material by construction. */
export interface ConnectionSummary {
  tenant: string
  mailbox: string
  scopes: string[]
  connectedAt: Date
  updatedAt: Date
  revokedAt?: Date
  revokedReason?: string
}

export interface SaveConnection {
  tenant: string
  mailbox: string
  scopes: string[]
  refreshToken: string
}

export interface TokenStore {
  /** Upsert. A re-consent replaces the credential and clears any revocation. */
  save(input: SaveConnection): Promise<void>
  /** The live connection, or null when there is none or its credential was dropped. */
  get(tenant: string): Promise<Connection | null>
  summary(tenant: string): Promise<ConnectionSummary | null>
  list(): Promise<ConnectionSummary[]>
  /** Drops the credential, keeps the row: an operator still needs to see what stopped and why. */
  markRevoked(tenant: string, reason: string): Promise<void>
}
