// Server-only environment validation. Never import from src/ (the Vite client
// bundle); secrets live in unprefixed vars that Vite never exposes.

export interface DbEnv {
  /** PostgreSQL connection string; unset selects SQLite. */
  databaseUrl: string | undefined
  sqlitePath: string
}

export interface ServerEnv {
  /** True when running on Vercel (any environment). */
  deployed: boolean
  baseURL: string
  authSecret: string
  xClientId: string
  xClientSecret: string
  db: DbEnv
}

export function loadDbEnv(env: NodeJS.ProcessEnv = process.env): DbEnv {
  return {
    databaseUrl: env.DATABASE_URL?.trim() || undefined,
    sqlitePath: env.SQLITE_PATH?.trim() || ".data/launch-campaign.sqlite",
  }
}

export function loadServerEnv(env: NodeJS.ProcessEnv = process.env): ServerEnv {
  const deployed = env.VERCEL === "1"
  const problems: string[] = []
  const required = (name: string): string => {
    const value = env[name]?.trim()
    if (!value) problems.push(`${name} is required`)
    return value ?? ""
  }

  const authSecret = required("BETTER_AUTH_SECRET")
  if (authSecret && authSecret.length < 32) {
    problems.push("BETTER_AUTH_SECRET must be at least 32 characters")
  }
  const xClientId = required("X_CLIENT_ID")
  const xClientSecret = required("X_CLIENT_SECRET")

  // Local default is the `vercel dev` origin.
  const baseURL = env.BETTER_AUTH_URL?.trim() || (deployed ? "" : "http://localhost:3000")
  if (!baseURL) {
    problems.push("BETTER_AUTH_URL is required in deployed environments")
  } else if (deployed && !baseURL.startsWith("https://")) {
    problems.push("BETTER_AUTH_URL must be an https URL in deployed environments")
  }

  const db = loadDbEnv(env)
  if (deployed && !db.databaseUrl) {
    problems.push("DATABASE_URL (PostgreSQL) is required in deployed environments")
  }

  if (problems.length > 0) {
    throw new Error(`Invalid server environment:\n  - ${problems.join("\n  - ")}`)
  }
  return { deployed, baseURL, authSecret, xClientId, xClientSecret, db }
}
