import { betterAuth, type BetterAuthPlugin } from "better-auth"
import { APIError, createAuthEndpoint } from "better-auth/api"
import { setSessionCookie } from "better-auth/cookies"
import { customSession } from "better-auth/plugins"
import { siwe } from "better-auth/plugins/siwe"
import { recoverMessageAddress } from "viem"
import { CAMPAIGN_SIWE_CHAIN_ID } from "../registration/siweMessage"
import { resolveCamp } from "./campaignStatus"
import type { CryptoAdapter } from "./crypto"
import type { Db } from "./db"
import { createDb } from "./db"
import { resolveEmailSender, type EmailSender } from "./email"
import { loadServerEnv, type ServerEnv } from "./env"
import { createPosthogEventSender, type EventCapture } from "./posthog"
import {
  createInlineBackgroundTasks,
  handleSignUp,
  type BackgroundTasks,
  type SignedUpUser,
} from "./invites"
import { migrate } from "./migrate"
import { createOgImageService, type OgImageService } from "./og-image"
import { ENTITLEMENT_PUSH_TIMEOUT_MS } from "./registration"
import { awardReward } from "./rewards"
import { parseWalletSessionRequest, verifyWalletSessionRequest } from "./walletSession"
import { WALLET_SESSION_MAX_SKEW_SECONDS } from "../../lib/walletSession"

export interface AuthConfig {
  db: Db
  baseURL: string
  /** Extra origins accepted beyond baseURL (wildcards ok; Vercel preview URLs), or a per-request
   * resolver (better-auth also calls it once at init with no request). */
  trustedOrigins?: string[] | ((request?: Request) => string[])
  secret: string
  /** Encrypts the (now dormant — no OAuth provider mints `account` rows anymore) tokens the
   * `account` table's hooks still guard; kept wired rather than ripped out with the X provider. */
  crypto: CryptoAdapter
  /** Runs after a first sign-up creates the user row (invite attribution, invite links, OG
   * card). Failures are logged and never block the sign-up. */
  onUserCreated?: (user: SignedUpUser, requestHeaders: Headers | null) => Promise<void>
}

/** better-auth's `walletAddress` (siwe plugin) column names, snake_cased like every other table. */
const WALLET_ADDRESS_FIELDS = {
  userId: "user_id",
  chainId: "chain_id",
  isPrimary: "is_primary",
  createdAt: "created_at",
} as const

/**
 * Verifies a campaign-account sign-in (registration-fee.md; src/registration/campaignAccount.ts):
 * a plain EIP-191 personal-sign recovery, since the signer is always a locally-held secp256k1 key,
 * never a smart-contract wallet — no ERC-1271 / RPC call needed.
 */
async function verifyCampaignSiweMessage(args: {
  message: string
  signature: string
  address: string
  chainId: number
}): Promise<boolean> {
  if (args.chainId !== CAMPAIGN_SIWE_CHAIN_ID) return false
  const recovered = await recoverMessageAddress({
    message: args.message,
    signature: args.signature as `0x${string}`,
  })
  return recovered.toLowerCase() === args.address.toLowerCase()
}

export type Auth = ReturnType<typeof createAuth>

// Schema shape shared by createAuth, migration generation, and the
// schema-completeness test so the checked-in SQL always covers it. Column
// names are snake_case (the `fields` maps for better-auth's core camelCase
// fields, `fieldName` for our additions); the API keys stay camelCase.
export const authSchemaOptions = {
  user: {
    fields: {
      // better-auth requires a non-null unique email as the account identifier; the siwe plugin
      // synthesizes one from the wallet address (`emailDomainName` below), so it lives under
      // sign_in_identifier. The real `email` column belongs to contactEmail: user-entered via the
      // notifications modal, NULL until then.
      email: "sign_in_identifier",
      emailVerified: "email_verified",
      createdAt: "created_at",
      updatedAt: "updated_at",
    },
    additionalFields: {
      contactEmail: { type: "string", required: false, fieldName: "email" },
      // The picked name (registration-fee.md Campaign), bound by the reserve proxy on the claim
      // server's 200 (src/api/reservations.ts); update-user may only restate it — see app.ts.
      handle: { type: "string", required: false },
      // Set by the eligibility claim endpoint (raw SQL, server/eligibility.ts) when a verified
      // proof awards the category; the update hook below freezes them against client writes.
      pastZkmoneyUser: { type: "boolean", required: false, fieldName: "past_zkmoney_user" },
      aztecTokenSaleParticipant: {
        type: "boolean",
        required: false,
        fieldName: "aztec_token_sale_participant",
      },
      // Set by the sign-up hook (raw SQL, server/invites.ts) from the invite cookie; frozen
      // against client writes like the flags above.
      referredByInviteCode: {
        type: "string",
        required: false,
        fieldName: "referred_by_invite_code",
      },
      // Per-source-type tallies of sign-ups through this user's invite links, incremented by the
      // same sign-up hook; frozen against client writes like the flags above.
      inviteCountGeneral: { type: "number", required: false, fieldName: "invite_count_general" },
      inviteCountShareOnX: {
        type: "number",
        required: false,
        fieldName: "invite_count_share_on_x",
      },
    },
  },
  session: {
    fields: {
      expiresAt: "expires_at",
      createdAt: "created_at",
      updatedAt: "updated_at",
      ipAddress: "ip_address",
      userAgent: "user_agent",
      userId: "user_id",
    },
  },
  account: {
    fields: {
      accountId: "account_id",
      providerId: "provider_id",
      userId: "user_id",
      accessToken: "access_token",
      refreshToken: "refresh_token",
      idToken: "id_token",
      accessTokenExpiresAt: "access_token_expires_at",
      refreshTokenExpiresAt: "refresh_token_expires_at",
      createdAt: "created_at",
      updatedAt: "updated_at",
    },
  },
  verification: {
    fields: {
      expiresAt: "expires_at",
      createdAt: "created_at",
      updatedAt: "updated_at",
    },
  },
} as const

async function encryptOAuthTokens<T extends { accessToken?: unknown; refreshToken?: unknown }>(
  crypto: CryptoAdapter,
  account: T,
): Promise<T> {
  const out = { ...account }
  for (const key of ["accessToken", "refreshToken"] as const) {
    const value = out[key]
    if (typeof value === "string" && value) {
      out[key] = (await crypto.encrypt(value)) as T[typeof key]
    }
  }
  return out
}

/**
 * The campaign's `siwe` plugin instance (registration-fee.md): the caller signs in with the
 * locally-held key `src/registration/campaignAccount.ts` derives from a passkey, never an injected
 * wallet. Exported (not inlined in `createAuth`) so `tests/migrations.test.ts` can run better-auth's
 * own migration planner over the identical plugin config — otherwise its `walletAddress` table's
 * field mapping would be invisible to the schema-completeness check.
 */
export function createCampaignSiwePlugin(baseURL: string) {
  return siwe({
    domain: new URL(baseURL).host,
    // No email collected (mirrors the old "we only collect your handle" promise) and no injected
    // wallet to look up an ENS name for.
    anonymous: true,
    emailDomainName: "wallet.invalid",
    getNonce: async () => crypto.randomUUID(),
    verifyMessage: verifyCampaignSiweMessage,
    schema: { walletAddress: { fields: WALLET_ADDRESS_FIELDS } },
  })
}

/**
 * `POST /api/auth/wallet-session`: the signed-in return leg of a campaign sign-in
 * (src/api/walletSession.ts). The wallet holds the bootstrap key after its passkey assertion but
 * not this origin's cookie, so it signs a proof and the campaign's own page posts it here. A known
 * key gets the same session `siwe/verify` would open; an unknown one is refused (404) rather than
 * signed up, and a state answers once: a replayed proof is 401.
 */
export function createWalletSessionPlugin(db: Db) {
  return {
    id: "wallet-session",
    endpoints: {
      walletSession: createAuthEndpoint("/wallet-session", { method: "POST" }, async (ctx) => {
        const req = parseWalletSessionRequest(ctx.body)
        if (!req) throw new APIError("BAD_REQUEST", { message: "Invalid wallet session payload" })
        const result = await verifyWalletSessionRequest(db, req)
        if (result.kind === "unauthorized") {
          throw new APIError("UNAUTHORIZED", { message: "Unauthorized" })
        }
        if (result.kind === "unknown-address") {
          throw new APIError("NOT_FOUND", { message: "Unknown address" })
        }
        const fresh = await ctx.context.internalAdapter.reserveVerificationValue({
          identifier: `wallet-session:${req.state}`,
          value: req.address.toLowerCase(),
          expiresAt: new Date((req.timestamp + WALLET_SESSION_MAX_SKEW_SECONDS) * 1000),
        })
        if (!fresh) throw new APIError("UNAUTHORIZED", { message: "Unauthorized" })
        const user = await ctx.context.internalAdapter.findUserById(result.userId)
        if (!user) throw new APIError("NOT_FOUND", { message: "Unknown address" })
        const session = await ctx.context.internalAdapter.createSession(user.id)
        await setSessionCookie(ctx, { session, user })
        return ctx.json({ success: true })
      }),
    },
  } satisfies BetterAuthPlugin
}

// Sessions are better-auth defaults: opaque tokens stored in the session table, sent as an
// HTTP-only cookie (Secure on https baseURLs); no cookie cache, so sign-out revokes server-side
// immediately.
export function createAuth(config: AuthConfig) {
  return betterAuth({
    baseURL: config.baseURL,
    basePath: "/api/auth",
    trustedOrigins: config.trustedOrigins,
    secret: config.secret,
    database: config.db.kind === "postgres" ? config.db.pool : config.db.database,
    ...authSchemaOptions,
    plugins: [
      createCampaignSiwePlugin(config.baseURL),
      createWalletSessionPlugin(config.db),
      // get-session (the HTTP endpoint and server-side auth.api.getSession alike) answers with
      // only what is consumed: the app shell reads name/image/handle, the invite counters and
      // whether the tag is earned, our endpoints read id and handle. The session record (token
      // included) never leaves the server.
      //
      // `tagEarned` comes from `resolveCamp`, the same rows the entitlement pushed to
      // account-service is decided from, so the price a screen shows is the price the signer will
      // quote.
      customSession(async ({ user }) => {
        const u = user as typeof user & {
          handle?: string | null
          inviteCountGeneral?: number | null
          inviteCountShareOnX?: number | null
        }
        return {
          user: {
            id: u.id,
            name: u.name,
            image: u.image ?? null,
            handle: u.handle ?? null,
            inviteCountGeneral: u.inviteCountGeneral ?? 0,
            inviteCountShareOnX: u.inviteCountShareOnX ?? 0,
            // A failed read prices the standard ask; it never signs the user out.
            tagEarned: await resolveCamp(config.db, u.id)
              .then((c) => c !== null)
              .catch(() => false),
          },
        }
      }),
    ],
    databaseHooks: {
      account: {
        // Tokens are written on account creation and refreshed on every repeat sign-in; both
        // paths pass through here so only ciphertext reaches the database. Readers (none today;
        // the share-verification job will be the first) must decrypt with the same adapter.
        create: {
          before: async (account) => ({ data: await encryptOAuthTokens(config.crypto, account) }),
        },
        update: {
          before: async (account) => ({ data: await encryptOAuthTokens(config.crypto, account) }),
        },
      },
      user: {
        create: {
          // Post-sign-up work (invite attribution, invite links, OG card) must
          // never break the OAuth callback; the request headers carry the
          // invite cookie the attribution reads.
          after: async (user, ctx) => {
            if (!config.onUserCreated) return
            const headers = ctx?.request?.headers ?? ctx?.headers ?? null
            const handle = (user as Record<string, unknown>).handle
            try {
              await config.onUserCreated(
                { id: user.id, handle: typeof handle === "string" ? handle : null },
                headers,
              )
            } catch (error) {
              console.error("post-sign-up hook failed:", error)
            }
          },
        },
        update: {
          // Everything but contactEmail (the notifications modal) and handle (the reserve flow,
          // once a name clears the claim server) is server-derived — eligibility flags and invite
          // attribution/tallies — and must reject a client write (hook results merge, so stripping
          // keys here would not remove them).
          before: async (user) => {
            const CLIENT_SETTABLE = new Set(["contactEmail", "handle"])
            const frozen = Object.keys(authSchemaOptions.user.additionalFields).filter(
              (key) => !CLIENT_SETTABLE.has(key) && key in user,
            )
            if (frozen.length > 0) {
              throw new APIError("BAD_REQUEST", {
                message: `${frozen.join(", ")} cannot be changed`,
              })
            }
          },
          // Saving a contact email is the add-email reward action; awarding is
          // idempotent, so re-fires on later updates are no-ops.
          after: async (user) => {
            const contactEmail = (user as Record<string, unknown>).contactEmail
            if (typeof contactEmail === "string" && contactEmail) {
              await awardReward(config.db, {
                userId: user.id,
                typeId: "add-email",
                email: contactEmail,
              }).catch((error) => console.error("add-email reward failed:", error))
            }
          },
        },
      },
    },
    telemetry: { enabled: false },
  })
}

/** Per-request wiring for the invite/OG endpoints, injected by createApiApp. */
export interface CampaignContext {
  /** Where the invite landing page sends humans (the main site). */
  siteUrl: string
  /** Other origins the site is served from (a parallel host). A visit arriving through one of them,
   * per the edge's x-forwarded-host, stays there instead of going to siteUrl. */
  siteOrigins: string[]
  inviteBaseUrl: string
  inviteCookieDomain: string | undefined
  og: OgImageService | null
  /** Directory GET /api/og-images serves from (the dev disk store); null = route disabled. */
  ogImagesDir: string | null
  /** VAPID public key handed to browsers for PushManager.subscribe; null = push disabled. */
  pushPublicKey: string | null
  /** Off-request work (OG card generation): in-process locally, async self-invoke on Lambda. */
  background: BackgroundTasks
  /** The claim server `/api/registration/reserve` proxies to (src/api/registration.ts). */
  accountServiceUrl: string
  /** Wire domain the `/api/registration/available` proxy hashes handles against (env.ts). */
  ensDomain: string
  /** Edge-stamped secret (lib/originTrust.ts) proving a request came through CloudFront or Vercel rather than
   * straight at the public API origin. Required in deployed environments; "" trusts forwarded
   * addresses on their own, which only local dev may do. */
  originSecret: string
  /** Accepted only during the documented overlap rotation. */
  originSecretPrevious: string | undefined
  /** Distinct stamp used by staging-hosted prod-backed previews. */
  originPreviewSecret: string | undefined
  /** Host suffix under which the preview stamp is accepted. */
  originPreviewHostSuffix: string | undefined
  /** Shared with account-service so proxied calls can name the viewer they are made for. */
  trustedProxyToken: string
  /** HMAC key for stored rate-limit keys, derived from the auth secret. */
  rateLimitPepper: string
  /** Shared bearer token for account-service's entitlements route; "" skips the write. */
  entitlementsToken: string
  /** Bound on one entitlement push (src/api/registration.ts); the push runs inside user requests. */
  entitlementsTimeoutMs: number
  /** Sender for the reminder emails (src/api/reminders.ts); null = email unconfigured. */
  reminderMailer: EmailSender | null
  /** Server-side PostHog capture (reminder_email_sent); null = PostHog unconfigured. */
  serverEvents: EventCapture | null
  /** True only for the in-process vite dev server, which is what gates the dev-only routes. */
  localDev: boolean
}

export interface ServerContext {
  auth: Auth
  db: Db
  campaign: CampaignContext
}

/** Runtime-specific pieces each entry injects: the dev server passes the local AES adapter and
 * keeps the default in-process background runner; the Lambda entry passes KMS and self-invoke. */
export interface ServerContextDeps {
  crypto: (env: ServerEnv) => CryptoAdapter
  background?: (db: Db, og: OgImageService | null) => BackgroundTasks
}

/** Both schemes of the host the request arrived on (the forwarded one behind a tunnel/proxy). */
function requestHostOrigins(request?: Request): string[] {
  const host = request?.headers.get("x-forwarded-host") ?? request?.headers.get("host")
  return host ? [`http://${host}`, `https://${host}`] : []
}

// Builds the full backend from process env. Each entry caches the promise across requests (and
// warm Lambda invocations). SQLite (local dev) auto-migrates on first use; Postgres (deployed)
// is migrated explicitly via `pnpm db:migrate`.
export async function createServerContext(deps: ServerContextDeps): Promise<ServerContext> {
  const env = loadServerEnv()
  const db = await createDb(env.db)
  if (db.kind === "sqlite") await migrate(db)
  const og = createOgImageService(env.og)
  const background = (deps.background ?? createInlineBackgroundTasks)(db, og)
  const auth = createAuth({
    db,
    baseURL: env.baseURL,
    // Local dev serves the API in-process on whatever host the browser used (`vite --host` exposes
    // LAN and forwarded hosts), so the request's own host is trusted; deployed envs list theirs.
    trustedOrigins: env.deployed
      ? env.trustedOrigins
      : (request) => [...env.trustedOrigins, ...requestHostOrigins(request)],
    secret: env.authSecret,
    crypto: deps.crypto(env),
    onUserCreated: (user, headers) => handleSignUp(db, og, background, user, headers),
  })
  const campaign: CampaignContext = {
    siteUrl: env.baseURL,
    // Exact origins only: the wildcard preview patterns are Better Auth's concern, not somewhere to
    // send a visitor.
    siteOrigins: env.trustedOrigins.filter((origin) => !origin.includes("*")),
    inviteBaseUrl: env.inviteBaseUrl,
    inviteCookieDomain: env.inviteCookieDomain,
    og,
    ogImagesDir: env.og.localDir ?? null,
    pushPublicKey: env.push.vapidPublicKey ?? null,
    background,
    accountServiceUrl: env.accountServiceUrl,
    ensDomain: env.ensDomain,
    originSecret: env.originSecret,
    originSecretPrevious: env.originSecretPrevious,
    originPreviewSecret: env.originPreviewSecret,
    originPreviewHostSuffix: env.originPreviewHostSuffix,
    trustedProxyToken: env.trustedProxyToken,
    rateLimitPepper: env.authSecret,
    entitlementsToken: env.entitlementsToken,
    entitlementsTimeoutMs: ENTITLEMENT_PUSH_TIMEOUT_MS,
    reminderMailer: resolveEmailSender() ?? null,
    serverEvents: createPosthogEventSender(),
    localDev: !env.deployed,
  }
  return { auth, db, campaign }
}
