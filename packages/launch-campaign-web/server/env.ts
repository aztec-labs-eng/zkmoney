// Server-only environment validation. Never import from src/ (the Vite client
// bundle); secrets live in unprefixed vars that Vite never exposes.

import { XAI_IMAGE_MODEL_DEFAULT } from "../lib/invite/constants"

export interface DbEnv {
  /** PostgreSQL connection string; unset selects SQLite. */
  databaseUrl: string | undefined
  sqlitePath: string
}

export interface OgImageEnv {
  xaiApiKey: string | undefined
  xaiModel: string
  bucket: string | undefined
  region: string | undefined
  accessKeyId: string | undefined
  secretAccessKey: string | undefined
  /** Overrides the derived S3 URL (e.g. a CloudFront domain in front of the bucket). */
  publicBaseUrl: string | undefined
  /** Local-disk store directory: the dev stand-in for S3, set only when no bucket is
   * configured outside deployed environments. Cards land here and are served by
   * GET /api/og-images. */
  localDir: string | undefined
}

export interface ServerEnv {
  /** True when running on Vercel (any environment). */
  deployed: boolean
  baseURL: string
  authSecret: string
  xClientId: string
  xClientSecret: string
  db: DbEnv
  /** Base invite links are shared under: a dedicated domain (https://invite.zk.money) in
   * deployed envs, the /invite path on the app origin locally. */
  inviteBaseUrl: string
  /** Cookie Domain for invite attribution across subdomains (e.g. ".zk.money" lets the cookie
   * set on invite.zk.money reach the OAuth callback on zk.money); unset = host-only. */
  inviteCookieDomain: string | undefined
  og: OgImageEnv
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

  const inviteBaseUrl =
    env.INVITE_LINK_BASE_URL?.trim().replace(/\/$/, "") || (baseURL ? `${baseURL}/invite` : "")

  // OG generation is a feature flag by presence: all-or-nothing per concern (S3, xAI), and a
  // missing concern only disables card images, never the deploy.
  const bucket = env.OG_IMAGE_BUCKET?.trim() || undefined
  const og: OgImageEnv = {
    xaiApiKey: env.XAI_API_KEY?.trim() || undefined,
    xaiModel: env.XAI_IMAGE_MODEL?.trim() || XAI_IMAGE_MODEL_DEFAULT,
    bucket,
    region: env.OG_IMAGE_S3_REGION?.trim() || undefined,
    accessKeyId: env.OG_IMAGE_S3_ACCESS_KEY_ID?.trim() || undefined,
    secretAccessKey: env.OG_IMAGE_S3_SECRET_ACCESS_KEY?.trim() || undefined,
    publicBaseUrl: env.OG_IMAGE_PUBLIC_BASE_URL?.trim() || undefined,
    // Deployed function filesystems are ephemeral, so the disk stand-in is dev-only.
    localDir: !deployed && !bucket ? ".data/og-images" : undefined,
  }
  if (og.bucket && !og.region) {
    problems.push("OG_IMAGE_S3_REGION is required when OG_IMAGE_BUCKET is set")
  }

  if (problems.length > 0) {
    throw new Error(`Invalid server environment:\n  - ${problems.join("\n  - ")}`)
  }
  return {
    deployed,
    baseURL,
    authSecret,
    xClientId,
    xClientSecret,
    db,
    inviteBaseUrl,
    inviteCookieDomain: env.INVITE_COOKIE_DOMAIN?.trim() || undefined,
    og,
  }
}
