import { betterAuth } from "better-auth"
import { APIError } from "better-auth/api"
import { customSession } from "better-auth/plugins"
import type { CryptoAdapter } from "./crypto"
import type { Db } from "./db"
import { createDb } from "./db"
import { loadServerEnv, type ServerEnv } from "./env"
import {
  createInlineBackgroundTasks,
  handleSignUp,
  type BackgroundTasks,
  type SignedUpUser,
} from "./invites"
import { migrate } from "./migrate"
import { createOgImageService, type OgImageService } from "./og-image"
import { awardReward } from "./rewards"

export interface AuthConfig {
  db: Db
  baseURL: string
  /** Extra origins accepted beyond baseURL (wildcards ok; Vercel preview URLs). */
  trustedOrigins?: string[]
  secret: string
  x: { clientId: string; clientSecret: string }
  /** Encrypts the X OAuth tokens before they hit the account table (KMS deployed, AES locally). */
  crypto: CryptoAdapter
  /** Runs after a first sign-up creates the user row (invite attribution, invite links, OG
   * card). Failures are logged and never block the sign-up. */
  onUserCreated?: (user: SignedUpUser, requestHeaders: Headers | null) => Promise<void>
}

export type Auth = ReturnType<typeof createAuth>

// Schema shape shared by createAuth, migration generation, and the
// schema-completeness test so the checked-in SQL always covers it. Column
// names are snake_case (the `fields` maps for better-auth's core camelCase
// fields, `fieldName` for our additions); the API keys stay camelCase.
//
// user.additionalFields is everything the X profile shows us under the
// granted scopes, snapshotted at account creation (values drift on X
// afterwards; a later re-read needs the stored tokens). Input must stay
// enabled: better-auth funnels provider-profile fields through the same
// parser as client input and would drop input:false fields; the update hook
// in createAuth keeps clients from rewriting them instead. Not persisted:
// confirmed_email (needs the users.email scope), the self-relative relation
// fields (connection_status, receives_your_dm, subscribes_to_you), entities
// (derived from description/url), and withheld (non-scalar moderation edge).
export const authSchemaOptions = {
  user: {
    fields: {
      // better-auth requires a non-null unique email as the account
      // identifier; ours is synthetic (<x-id>@x.invalid, see getUserInfo), so
      // it lives under sign_in_identifier. The real `email` column belongs to
      // contactEmail below: user-entered via the notifications modal, NULL
      // until then.
      email: "sign_in_identifier",
      emailVerified: "email_verified",
      createdAt: "created_at",
      updatedAt: "updated_at",
    },
    additionalFields: {
      contactEmail: { type: "string", required: false, fieldName: "email" },
      handle: { type: "string", required: false },
      xVerified: { type: "boolean", required: false, fieldName: "x_verified" },
      xVerifiedType: { type: "string", required: false, fieldName: "x_verified_type" },
      xIdentityVerified: { type: "boolean", required: false, fieldName: "x_identity_verified" },
      xParody: { type: "boolean", required: false, fieldName: "x_parody" },
      xSubscriptionType: { type: "string", required: false, fieldName: "x_subscription_type" },
      xProtected: { type: "boolean", required: false, fieldName: "x_protected" },
      xCreatedAt: { type: "date", required: false, fieldName: "x_created_at" },
      xDescription: { type: "string", required: false, fieldName: "x_description" },
      xLocation: { type: "string", required: false, fieldName: "x_location" },
      xUrl: { type: "string", required: false, fieldName: "x_url" },
      xBannerUrl: { type: "string", required: false, fieldName: "x_banner_url" },
      xFollowersCount: { type: "number", required: false, fieldName: "x_followers_count" },
      xFollowingCount: { type: "number", required: false, fieldName: "x_following_count" },
      xPostCount: { type: "number", required: false, fieldName: "x_post_count" },
      xListedCount: { type: "number", required: false, fieldName: "x_listed_count" },
      xVerifiedFollowersCount: {
        type: "number",
        required: false,
        fieldName: "x_verified_followers_count",
      },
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

const X_USER_FIELDS = [
  "profile_image_url",
  "verified",
  "verified_type",
  "is_identity_verified",
  "parody",
  "subscription_type",
  "protected",
  "created_at",
  "description",
  "location",
  "url",
  "profile_banner_url",
  "public_metrics",
  "verified_followers_count",
].join(",")

// Sign in with X only (better-auth's provider id for X is "twitter").
// Sessions are better-auth defaults: opaque tokens stored in the session
// table, sent as an HTTP-only cookie (Secure on https baseURLs); no cookie
// cache, so sign-out revokes server-side immediately.
export function createAuth(config: AuthConfig) {
  return betterAuth({
    baseURL: config.baseURL,
    basePath: "/api/auth",
    trustedOrigins: config.trustedOrigins,
    secret: config.secret,
    database: config.db.kind === "postgres" ? config.db.pool : config.db.database,
    ...authSchemaOptions,
    plugins: [
      // get-session (the HTTP endpoint and server-side auth.api.getSession alike) answers with
      // only what is consumed: the app shell reads name/image/handle and the invite counters,
      // our endpoints read id and handle. The session record (token included), the synthetic
      // email, and the X profile snapshot never leave the server.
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
          },
        }
      }),
    ],
    socialProviders: {
      twitter: {
        clientId: config.x.clientId,
        clientSecret: config.x.clientSecret,
        // users.read + tweet.read are the floor for X's /2/users/me.
        // offline.access adds the refresh token the share-verification job
        // needs to read posts after the 2h access token expires ("Share your
        // tag" queue jump, ULT-453). users.email stays excluded: we only
        // collect the handle, so the username doubles as the email value.
        disableDefaultScope: true,
        scope: ["users.read", "tweet.read", "offline.access"],
        // Replaces the provider's default userinfo fetch (which only asks for
        // profile_image_url) so one request captures the whole snapshot in
        // userModel. Keeps the default's email fallback semantics.
        getUserInfo: async (token) => {
          const res = await fetch(`https://api.x.com/2/users/me?user.fields=${X_USER_FIELDS}`, {
            headers: { Authorization: `Bearer ${token.accessToken}` },
          })
          if (!res.ok) return null
          const profile = (await res.json()) as {
            data: {
              id: string
              name: string
              username: string
              profile_image_url?: string
              verified?: boolean
              verified_type?: string
              is_identity_verified?: boolean
              parody?: boolean
              subscription_type?: string
              protected?: boolean
              created_at?: string
              description?: string
              location?: string
              url?: string
              profile_banner_url?: string
              public_metrics?: {
                followers_count?: number
                following_count?: number
                tweet_count?: number
                listed_count?: number
              }
              verified_followers_count?: number
            }
          }
          const u = profile.data
          return {
            user: {
              id: u.id,
              name: u.name,
              // Synthetic identifier from the immutable numeric X id (.invalid
              // is the RFC-reserved TLD): X never discloses the real email
              // under our scopes, and handles are mutable/recyclable so they
              // would collide here eventually.
              email: `${u.id}@x.invalid`,
              emailVerified: false,
              image: u.profile_image_url,
              handle: u.username,
              xVerified: u.verified ?? false,
              xVerifiedType: u.verified_type,
              xIdentityVerified: u.is_identity_verified ?? false,
              xParody: u.parody ?? false,
              xSubscriptionType: u.subscription_type,
              xProtected: u.protected ?? false,
              xCreatedAt: u.created_at ? new Date(u.created_at) : undefined,
              xDescription: u.description,
              xLocation: u.location,
              xUrl: u.url,
              xBannerUrl: u.profile_banner_url,
              xFollowersCount: u.public_metrics?.followers_count,
              xFollowingCount: u.public_metrics?.following_count,
              xPostCount: u.public_metrics?.tweet_count,
              xListedCount: u.public_metrics?.listed_count,
              xVerifiedFollowersCount: u.verified_followers_count,
            },
            data: profile,
          }
        },
      },
    },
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
          // The X snapshot comes only from the OAuth profile at account
          // creation; reject any update that touches it (hook results merge,
          // so stripping keys here would not remove them). contactEmail is
          // the exception: the notifications modal sets it via update-user.
          before: async (user) => {
            const frozen = Object.keys(authSchemaOptions.user.additionalFields).filter(
              (key) => key !== "contactEmail" && key in user,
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
  inviteBaseUrl: string
  inviteCookieDomain: string | undefined
  og: OgImageService | null
  /** Directory GET /api/og-images serves from (the dev disk store); null = route disabled. */
  ogImagesDir: string | null
  /** VAPID public key handed to browsers for PushManager.subscribe; null = push disabled. */
  pushPublicKey: string | null
  /** Off-request work (OG card generation): in-process locally, async self-invoke on Lambda. */
  background: BackgroundTasks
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
    trustedOrigins: env.trustedOrigins,
    secret: env.authSecret,
    x: { clientId: env.xClientId, clientSecret: env.xClientSecret },
    crypto: deps.crypto(env),
    onUserCreated: (user, headers) => handleSignUp(db, og, background, user, headers),
  })
  const campaign: CampaignContext = {
    siteUrl: env.baseURL,
    inviteBaseUrl: env.inviteBaseUrl,
    inviteCookieDomain: env.inviteCookieDomain,
    og,
    ogImagesDir: env.og.localDir ?? null,
    pushPublicKey: env.push.vapidPublicKey ?? null,
    background,
  }
  return { auth, db, campaign }
}
