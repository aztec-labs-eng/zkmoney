export interface E2EWorld {
  env: Record<string, string>
  onChange(listener: () => void): () => void
  accountDb: { query(sql: string, params?: unknown[]): Promise<{ rows: unknown[] }> }
  stop(): Promise<void>
}

export type StartE2EWorld = (snapshotDir: string) => Promise<E2EWorld>
