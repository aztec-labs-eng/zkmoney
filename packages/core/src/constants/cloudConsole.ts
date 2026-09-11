export const CLOUD_CONSOLE_LIMITS = {
  defaultDays: 7,
  retentionDays: 90,
  defaultPageSize: 50,
  maxPageSize: 100,
  minSearchCharacters: 3,
  statementTimeoutMs: 3000,
  poolSize: 3,
  maxSessionSeconds: 3600,
} as const
