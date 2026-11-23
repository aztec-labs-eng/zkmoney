// What a test process holds of an E2E world (world.ts). Kept apart from world.ts, whose imports reach every
// service's sources, so a consumer typechecks against this alone and sandbox-env's own typecheck covers the rest.

export interface E2EWorld {
  /** What the test process reads to find this world (the shared stack's env names), all placeholder URLs. */
  env: Record<string, string>
  /** Called once the world's state may have changed (an L1 or L2 block), for whatever waits on it. */
  onChange(listener: () => void): () => void
  /** account-service's database, for a spec that seeds it directly. */
  accountDb: { query(sql: string, params?: unknown[]): Promise<{ rows: unknown[] }> }
  /** The origins the mock OHTTP gateway has forwarded a request to. */
  relayedOrigins(): string[]
  stop(): Promise<void>
}

export type StartE2EWorld = (snapshotDir: string) => Promise<E2EWorld>
