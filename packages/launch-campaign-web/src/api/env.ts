// Server-only environment validation. Never import from client code (anything the src/main.tsx
// graph reaches); secrets live in unprefixed vars that Vite never exposes.

import { XAI_IMAGE_MODEL_DEFAULT } from "../../lib/invite/constants"

export interface DbEnv {
  /** Direct PostgreSQL connection; SQLite is selected when this and rdsProxy are unset. */
  databaseUrl: string | undefined
  sqlitePath: string
  /** AWS-managed connection used when DATABASE_CONNECTION_MODE selects IAM authentication. */
  rdsProxy?: {
    host: string
    port: number
    database: string
    username: string
    region: string
    applicationName: string
  }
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

export interface PushEnv {
  /** VAPID keypair (generate once: npx web-push generate-vapid-keys). Both or neither; unset
   * disables the real subscribe flow (the Enable button falls back to permission-only). */
  vapidPublicKey: string | undefined
  vapidPrivateKey: string | undefined
  vapidSubject: string
  /** SQS queue for broadcast dispatch (staging/production; iac/launch-campaign provisions it).
   * Unset = the broadcast CLI sends directly and blocks until done (dev). Credentials come from
   * the ambient AWS chain (SSO profile, standard AWS_* env vars, or the Lambda role). */
  sqsQueueUrl: string | undefined
  sqsRegion: string | undefined
}

export interface ServerEnv {
  /** True when running in AWS Lambda (any environment); the runtime sets the marker itself. */
  deployed: boolean
  baseURL: string
  /** Extra origins Better Auth accepts state-changing requests from, beyond baseURL (wildcards
   * ok, e.g. https://launch-campaign-*-team.vercel.app for Vercel previews). */
  trustedOrigins: string[]
  authSecret: string
  /** The claim server this app proxies `/api/registration/reserve` to (registration-fee.md;
   * src/api/registration.ts). account-service listens on 8060 — off the SIP ports 5060/5061 that
   * browsers and undici fetch refuse as unsafe. */
  accountServiceUrl: string
  /** Edge-stamped secret proving a request came through our edge (the Vercel middleware or the
   * CloudFront function); "" disables the check. */
  originSecret: string
  originSecretPrevious: string | undefined
  /** Distinct stamp accepted only for a host under originPreviewHostSuffix. */
  originPreviewSecret: string | undefined
  originPreviewHostSuffix: string | undefined
  /** Shared with account-service, letting this app name the viewer a proxied call is made for so
   * its limiter budgets per visitor rather than per Lambda; "" leaves that keying to the peer. */
  trustedProxyToken: string
  /** Shared bearer token for account-service's entitlements route; "" skips the write. */
  entitlementsToken: string
  /** Wire domain the availability proxy hashes handles against (`/domain/available`). Read from the
   * SAME `VITE_ENS_DOMAIN` the client hashes with, so the checked name can never drift from the
   * reserved one. */
  ensDomain: string
  db: DbEnv
  /** Base invite links are shared under: a dedicated domain (https://invite.zk.money) in
   * deployed envs, the /invite path on the app origin locally. */
  inviteBaseUrl: string
  /** Cookie Domain for invite attribution across subdomains (e.g. ".zk.money" lets the cookie
   * set on invite.zk.money reach the OAuth callback on zk.money); unset = host-only. */
  inviteCookieDomain: string | undefined
  og: OgImageEnv
  push: PushEnv
}

export function loadDbEnv(env: NodeJS.ProcessEnv = process.env): DbEnv {
  const databaseUrl = env.DATABASE_URL?.trim() || undefined
  const sqlitePath = env.SQLITE_PATH?.trim() || ".data/launch-campaign.sqlite"
  const connectionMode = env.DATABASE_CONNECTION_MODE?.trim() || "direct"
  if (connectionMode === "direct") return { databaseUrl, sqlitePath }
  if (connectionMode !== "rds-proxy-iam") {
    throw new Error(`DATABASE_CONNECTION_MODE must be "direct" or "rds-proxy-iam"`)
  }

  const values = {
    host: env.DATABASE_PROXY_HOST?.trim(),
    database: env.DATABASE_PROXY_DATABASE?.trim(),
    username: env.DATABASE_PROXY_USER?.trim(),
    region: env.DATABASE_PROXY_AWS_REGION?.trim(),
  }
  const required = [
    ["DATABASE_PROXY_HOST", values.host],
    ["DATABASE_PROXY_DATABASE", values.database],
    ["DATABASE_PROXY_USER", values.username],
    ["DATABASE_PROXY_AWS_REGION", values.region],
  ] as const
  const missing: string[] = required.filter(([, value]) => !value).map(([name]) => name)
  const portText = env.DATABASE_PROXY_PORT?.trim() || "5432"
  const port = Number(portText)
  if (!Number.isInteger(port) || port < 1 || port > 65_535) missing.push("DATABASE_PROXY_PORT")
  if (missing.length > 0) {
    throw new Error(`RDS Proxy configuration missing or invalid: ${missing.join(", ")}`)
  }

  return {
    databaseUrl,
    sqlitePath,
    rdsProxy: {
      host: values.host!,
      port,
      database: values.database!,
      username: values.username!,
      region: values.region!,
      applicationName: env.DATABASE_APPLICATION_NAME?.trim() || "launch-campaign",
    },
  }
}

/** Standalone so the push CLIs can load it without the full server env; the concrete consumers
 * (web-push sender, SQS client) validate what they actually need at use time. */
export function loadPushEnv(env: NodeJS.ProcessEnv = process.env): PushEnv {
  return {
    vapidPublicKey: env.VAPID_PUBLIC_KEY?.trim() || undefined,
    vapidPrivateKey: env.VAPID_PRIVATE_KEY?.trim() || undefined,
    vapidSubject: env.VAPID_SUBJECT?.trim() || "mailto:hello@zk.money",
    sqsQueueUrl: env.PUSH_SQS_QUEUE_URL?.trim() || undefined,
    sqsRegion: env.PUSH_SQS_REGION?.trim() || undefined,
  }
}

export function loadServerEnv(env: NodeJS.ProcessEnv = process.env): ServerEnv {
  const deployed = Boolean(env.AWS_LAMBDA_FUNCTION_NAME?.trim())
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
  // No default in deployed environments: account-service isn't browser-reachable, so a missing
  // URL must fail loudly rather than silently proxy to localhost.
  const accountServiceUrl =
    env.ACCOUNT_SERVICE_URL?.trim() || (deployed ? "" : "http://localhost:8060")
  if (!accountServiceUrl) problems.push("ACCOUNT_SERVICE_URL is required in deployed environments")

  // Shared with the edge middleware (lib/originTrust.ts). Unset, any caller can claim any client
  // address, and the per-IP limits are then keyed on a header the attacker chooses. Deployed
  // environments must set it: the AWS API origin is publicly resolvable, so nothing else keeps a
  // request that skipped the edge from being believed.
  const originSecret = env.CAMPAIGN_ORIGIN_SECRET?.trim() ?? ""
  const originSecretPrevious = env.CAMPAIGN_ORIGIN_SECRET_PREVIOUS?.trim() || undefined
  const originPreviewSecret = env.CAMPAIGN_PREVIEW_ORIGIN_SECRET?.trim() || undefined
  const originPreviewHostSuffix = env.CAMPAIGN_PREVIEW_HOST_SUFFIX?.trim() || undefined
  if (deployed && !originSecret) {
    problems.push("CAMPAIGN_ORIGIN_SECRET is required in deployed environments")
  }

  // Optional: unset means account-service budgets every campaign visitor against this app's egress
  // address. Must match ACCOUNT_TRUSTED_PROXY_TOKEN there.
  const trustedProxyToken = env.ACCOUNT_TRUSTED_PROXY_TOKEN?.trim() ?? ""

  // The SAME variable account-service reads: one secret, one name, so it cannot be set on one
  // side and forgotten on the other. Unset skips the write, and account-service leaves the route
  // unmounted there too.
  const entitlementsToken = env.ACCOUNT_ENTITLEMENTS_TOKEN?.trim() ?? ""

  // Signs the campaign's word that a user earned their tag. Unset attests nothing, so
  // account-service quotes every name the standard schedule.
  const statusSigningKey = env.CAMPAIGN_STATUS_SIGNING_KEY?.trim() || undefined
  if (statusSigningKey && !/^0x[0-9a-fA-F]{64}$/.test(statusSigningKey)) {
    problems.push("CAMPAIGN_STATUS_SIGNING_KEY must be a 0x 32-byte hex private key")
  }
  // Must match account-service's own chainId, or every attestation fails verification there.
  const statusChainId = Number(env.CAMPAIGN_STATUS_CHAIN_ID?.trim() || "1")

  // The client's own `VITE_ENS_DOMAIN` (visible to the server via process.env), so one value feeds
  // both the reserve hash and the availability hash; same default as Register.tsx.
  const ensDomain = env.VITE_ENS_DOMAIN?.trim() || "oxidestaging.eth"

  // Local default is the vite dev server origin.
  const baseURL = env.BETTER_AUTH_URL?.trim() || (deployed ? "" : "http://localhost:3000")
  if (!baseURL) {
    problems.push("BETTER_AUTH_URL is required in deployed environments")
  } else if (deployed && !baseURL.startsWith("https://")) {
    problems.push("BETTER_AUTH_URL must be an https URL in deployed environments")
  }

  const db = loadDbEnv(env)
  if (deployed && !db.databaseUrl && !db.rdsProxy) {
    problems.push("DATABASE_URL or RDS Proxy configuration is required in deployed environments")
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

  const push = loadPushEnv(env)
  if (Boolean(push.vapidPublicKey) !== Boolean(push.vapidPrivateKey)) {
    problems.push("VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY must be set together")
  }
  if (push.sqsQueueUrl && !push.sqsRegion) {
    problems.push("PUSH_SQS_REGION is required when PUSH_SQS_QUEUE_URL is set")
  }

  if (problems.length > 0) {
    throw new Error(`Invalid server environment:\n  - ${problems.join("\n  - ")}`)
  }
  return {
    deployed,
    baseURL,
    trustedOrigins:
      env.TRUSTED_ORIGINS?.split(",")
        .map((s) => s.trim())
        .filter(Boolean) ?? [],
    authSecret,
    accountServiceUrl,
    originSecret,
    originSecretPrevious,
    originPreviewSecret,
    originPreviewHostSuffix,
    trustedProxyToken,
    entitlementsToken,
    ensDomain,
    db,
    inviteBaseUrl,
    inviteCookieDomain: env.INVITE_COOKIE_DOMAIN?.trim() || undefined,
    og,
    push,
  }
}
