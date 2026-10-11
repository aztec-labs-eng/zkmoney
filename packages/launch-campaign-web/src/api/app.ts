// The backend's shared Hono app: every /api route plus the /invite/:code landing page, served by
// the AWS Lambda entry (src/api/lambda.ts) in deployed environments, by @hono/vite-dev-server
// inside plain `vite` locally (src/api/dev.ts), and mounted directly in tests. Add new API routes
// here; domain logic stays in the sibling modules. Runtime-specific wiring (KMS, Secrets Manager,
// self-invocation) lives under src/api/aws/, never here.

import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { Hono } from "hono"
import type { Context } from "hono"
import { setCookie } from "hono/cookie"
import { cors } from "hono/cors"
import { HTTPException } from "hono/http-exception"
import type { ContentfulStatusCode } from "hono/utils/http-status"
import { isAddress, namehash, toHex, type Hex } from "viem"
import {
  ELIGIBLE_ADDRESS_CATEGORY_ID,
  type EligibleAddressCategoryId,
} from "../../lib/eligibility/constants"
import { eligibilityPublicInputs } from "../../lib/eligibility/prover/public-inputs"
import { verifyEligibilityProof } from "../../lib/eligibility/prover/verify"
import {
  INVITE_CODE_RE,
  INVITE_COOKIE_MAX_AGE_SECONDS,
  INVITE_COOKIE_NAME,
  OG_IMAGE_HEIGHT,
  OG_IMAGE_WIDTH,
  SITE_CARD,
  inviteTagFromPath,
  ogImageKey,
} from "../../lib/invite/constants"
import { EDGE_VIEWER_IP_HEADER, ORIGIN_VERIFY_HEADER } from "../../lib/originTrust"
import { CLIENT_ASSERTED_ACTIONS, type RewardActionTypeId } from "../../lib/rewards/constants"
import { parseAdmissionVerifyRequest, verifyAdmissionByAddress } from "./admissionVerify"
import type { Auth, CampaignContext } from "./auth"
import { dbGet, dbRun, dbTransaction, type Db } from "./db"
import {
  claimedCategories,
  claimExists,
  ELIGIBILITY_ROOT,
  insertClaim,
  setUserCategoryFlag,
} from "./eligibility"
import {
  createInlineBackgroundTasks,
  ensureInviteLinks,
  ensureOgImageWithin,
  findInviteByCode,
  findInviteByHandle,
  inviteOwnerHandle,
  recordInviteVisit,
} from "./invites"
import {
  isPushReceiptEvent,
  isValidSubscription,
  recordPushReceipt,
  savePushSubscription,
} from "./push"
import { setAccessGranted } from "./access"
import {
  creditedReferrals,
  recordTagEarned,
  resolveCamp,
  subjectAddress,
  tagEarnedRecorded,
} from "./campaignStatus"
import { createRateLimiter } from "./rateLimit"
import { acceptedStamps, originStampMatches, stampsOverlap } from "./originStamp"
import { admissionState, awardReward, CATEGORY_REWARD_TYPE } from "./rewards"
import {
  BOOTSTRAP_SIGNATURE_HEADER,
  ENTITLEMENT_PUSH_TIMEOUT_MS,
  grantEntitlement,
  proxyCheckAvailability,
  proxyPredictAccount,
  proxyReservationLookup,
  proxyReserveName,
} from "./registration"
import {
  enableReminders,
  reminderContactEmail,
  remindersOnUrl,
  unsubscribeReminders,
  type ReminderDeps,
} from "./reminders"
import { recordReservation, reservedHandle } from "./reservations"
import { parseTagClaimedRequest, verifyAndRecordTagClaimed } from "./tagClaimed"
import { isBareTag } from "../tagShape"

/** h3-shaped JSON error ({statusCode, statusMessage}), rendered as-is by the app's onError. */
function apiError(statusCode: 400 | 401 | 403 | 404 | 409, statusMessage: string): HTTPException {
  return new HTTPException(statusCode, {
    res: Response.json({ statusCode, statusMessage }, { status: statusCode }),
  })
}

const escapeHtml = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  )

/** The unsubscribe route's pages. */
const reminderPage = (heading: string, body: string) => `<!doctype html>
<html lang="en">
<head><meta charset="utf-8" /><title>${heading}</title>
<meta name="viewport" content="width=device-width, initial-scale=1" /></head>
<body style="margin:0;padding:48px 24px;background:#111114;color:#fdfdfd;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;text-align:center">
<h1 style="font-size:20px">${heading}</h1>
${body}
</body>
</html>
`

// One file under og/ or og/v<n>/, so the key can never traverse out of the store directory.
const OG_KEY_RE = /^og\/(?:v[0-9]{1,3}\/)?[a-z0-9_.-]{1,64}\.png$/

// How long the invite landing page waits for an outdated card to render before serving the site
// card and finishing the work off-request.
const OG_VISIT_WAIT_MS = 5_000

const ELIGIBILITY_CATEGORIES: number[] = Object.values(ELIGIBLE_ADDRESS_CATEGORY_ID)

const MINUTE = 60_000

/** The transport peer: the dev server's Node socket or the API Gateway event, duck-typed off c.env
 * (no AWS imports). Unspoofable, but behind the Vercel rewrite it is the edge, not the viewer. */
function transportAddress(c: Context): string | null {
  const env = c.env as
    | {
        incoming?: { socket?: { remoteAddress?: string } }
        event?: { requestContext?: { http?: { sourceIp?: string } } }
      }
    | undefined
  return env?.incoming?.socket?.remoteAddress ?? env?.event?.requestContext?.http?.sourceIp ?? null
}

let unstampedWarned = false

interface OriginTrust {
  enabled: boolean
  canonical: string[]
  preview: string[]
  previewHostSuffix: string | undefined
}

function hasTrustedOriginStamp(c: Context, trust: OriginTrust): boolean {
  return originStampMatches(
    c.req.header(ORIGIN_VERIFY_HEADER),
    c.req.header("x-forwarded-host"),
    trust.canonical,
    trust.preview,
    trust.previewHostSuffix,
  )
}

/** A secret set here but not at the edge collapses every visitor onto the edge's own address, so
 * say it once rather than letting the shared bucket look like ordinary rate limiting. */
function warnOnceUnstamped(): void {
  if (unstampedWarned) return
  unstampedWarned = true
  console.warn(
    "[originTrust] request carried no valid edge stamp; rejecting request. Edge traffic reaching " +
      "here unstamped means the edge's origin-secret key differs from the API's configured " +
      "canonical or preview credential.",
  )
}

/**
 * Best client address available. Behind the edge stamp (lib/originTrust.ts) the forwarded headers
 * are believed: Vercel overwrites x-real-ip with the viewer, and the CloudFront function writes the
 * viewer into EDGE_VIEWER_IP_HEADER (CloudFront removes a viewer's x-real-ip and only appends to
 * x-forwarded-for). The API origin is a public domain anything can dial directly and set its own
 * headers on; the global stamp middleware rejects unstamped requests before this runs. Retain
 * the transport fallback here for callers outside that middleware. With no secret configured
 * there is no stamp to check and the headers are read on their own.
 */
function clientAddress(c: Context, trust: OriginTrust): string | null {
  if (trust.enabled && !hasTrustedOriginStamp(c, trust)) {
    warnOnceUnstamped()
    return transportAddress(c)
  }
  const real = c.req.header("x-real-ip")
  if (real) return real
  const edge = c.req.header(EDGE_VIEWER_IP_HEADER)
  if (edge) return edge
  const forwarded = c.req.header("x-forwarded-for")?.split(",")[0]?.trim()
  if (forwarded) return forwarded
  return transportAddress(c)
}

const CAMPAIGN_DEFAULTS: Omit<CampaignContext, "background"> = {
  localDev: true,
  siteUrl: "http://localhost:3000",
  siteOrigins: [],
  inviteBaseUrl: "http://localhost:3000/invite",
  inviteCookieDomain: undefined,
  og: null,
  ogImagesDir: null,
  pushPublicKey: null,
  accountServiceUrl: "http://localhost:5060",
  ensDomain: "oxidestaging.eth",
  originSecret: "",
  originSecretPrevious: undefined,
  originPreviewSecret: undefined,
  originPreviewHostSuffix: undefined,
  trustedProxyToken: "",
  rateLimitPepper: "launch-campaign-dev-pepper",
  entitlementsToken: "",
  entitlementsTimeoutMs: ENTITLEMENT_PUSH_TIMEOUT_MS,
  reminderMailer: null,
  serverEvents: null,
}

/**
 * The site origin this request arrived through: the edge's x-forwarded-host when it names siteUrl or
 * one of siteOrigins (a parallel host keeps its visitors), else siteUrl. Exact matches only, so a
 * forged header can send a viewer nowhere but our own hosts.
 */
function requestSiteUrl(c: Context, ctx: CampaignContext): string {
  const host = c.req.header("x-forwarded-host")?.trim()
  if (!host) return ctx.siteUrl
  const allowed = new Set(
    [ctx.siteUrl, ...ctx.siteOrigins].map((origin) => origin.replace(/\/$/, "")),
  )
  for (const origin of [`https://${host}`, `http://${host}`]) if (allowed.has(origin)) return origin
  return ctx.siteUrl
}

export function createApiApp(auth: Auth, db: Db, campaign?: Partial<CampaignContext>): Hono {
  const ctx: CampaignContext = {
    ...CAMPAIGN_DEFAULTS,
    background: campaign?.background ?? createInlineBackgroundTasks(db, campaign?.og ?? null),
    ...campaign,
  }

  const app = new Hono()

  app.onError((error, c) => {
    if (error instanceof HTTPException) return error.getResponse()
    console.error("launch-campaign API error:", error)
    return c.json({ statusCode: 500, statusMessage: "Internal Server Error" }, 500)
  })
  app.notFound((c) =>
    c.json({ statusCode: 404, statusMessage: `Cannot find any path matching ${c.req.path}.` }, 404),
  )

  // Global and before all rate limits: direct origin traffic must not reach a DB counter,
  // including on routes that never ask for a client address. Local dev may omit the secret.
  const originTrust: OriginTrust = {
    enabled: Boolean(ctx.originSecret || ctx.originPreviewSecret),
    canonical: acceptedStamps(ctx.originSecret, ctx.originSecretPrevious),
    preview: acceptedStamps(ctx.originPreviewSecret ?? ""),
    previewHostSuffix: ctx.originPreviewHostSuffix,
  }
  if (stampsOverlap(originTrust.canonical, originTrust.preview)) {
    throw new Error("CAMPAIGN_PREVIEW_ORIGIN_SECRET must be distinct from canonical origin stamps")
  }
  app.use("*", async (c, next) => {
    if (originTrust.enabled && !hasTrustedOriginStamp(c, originTrust)) {
      warnOnceUnstamped()
      throw apiError(403, "Forbidden")
    }
    await next()
  })

  /**
   * Per-IP ceilings on the public surface: every unauthenticated route, plus the authenticated
   * ones whose work is worth flooding (the proof verification, the account-service hop). Sized for
   * real use — a name pick types several characters, a share fires a few actions. Each bucket is
   * counted separately, so a flood on one route never spends another's allowance.
   */
  const limiter = createRateLimiter(db, ctx.rateLimitPepper, (c) => clientAddress(c, originTrust))
  app.use("/api/auth/*", limiter.limit("auth", { limit: 18, windowMs: MINUTE }))
  app.use("/api/eligibility/claim", limiter.limit("claim", { limit: 5, windowMs: 60 * MINUTE }))
  app.use(
    "/api/registration/available",
    limiter.limit("available", { limit: 15, windowMs: MINUTE }),
  )
  app.use("/api/actions/*", limiter.limit("actions", { limit: 5, windowMs: MINUTE }))
  app.use("/api/push/*", limiter.limit("push", { limit: 30, windowMs: MINUTE }))
  app.use("/invite/:code", limiter.limit("invite-visit", { limit: 30, windowMs: MINUTE }))
  app.use("/api/invite-visit/:code", limiter.limit("invite-visit", { limit: 30, windowMs: MINUTE }))
  app.use("/api/invites/mine", limiter.limit("invites", { limit: 10, windowMs: MINUTE }))
  app.use("/api/admission", limiter.limit("admission", { limit: 10, windowMs: MINUTE }))
  app.use("/api/registration/owner", limiter.limit("owner", { limit: 10, windowMs: MINUTE }))
  app.use("/api/eligibility/root", limiter.limit("root", { limit: 20, windowMs: MINUTE }))
  app.use("/api/og-images/*", limiter.limit("og-images", { limit: 60, windowMs: MINUTE }))
  app.use("/api/reminders", limiter.limit("reminders", { limit: 10, windowMs: MINUTE }))
  app.use("/api/reminders/*", limiter.limit("reminders", { limit: 10, windowMs: MINUTE }))

  /** The signed-in user's id, or a 401. */
  async function requireUserId(c: Context): Promise<string> {
    const session = await auth.api.getSession({ headers: c.req.raw.headers })
    if (!session) throw apiError(401, "Unauthorized")
    return session.user.id
  }

  /**
   * Tells account-service what this user earned, so it prices their name accordingly, and stamps
   * the tag-earned milestone. Called wherever a camp can be reached; idempotent on the far side,
   * so a repeat is a no-op and a failure costs a retry on the user's next action rather than the
   * tag.
   */
  async function syncEntitlement(userId: string): Promise<void> {
    const stampDue = !(await tagEarnedRecorded(db, userId))
    let pushDue = false
    if (ctx.entitlementsToken) {
      const pushed = await dbGet<{ camp: string | null }>(
        db,
        `select "entitlement_camp" as "camp" from "user" where "id" = ?`,
        [userId],
      )
      pushDue = !pushed?.camp
    }
    if (!stampDue && !pushDue) return
    const camp = await resolveCamp(db, userId)
    if (camp === null) return
    if (stampDue) await recordTagEarned(db, userId, camp)
    if (!pushDue) return
    const subject = await subjectAddress(db, userId)
    if (!subject) return
    const granted = await grantEntitlement(
      { accountServiceUrl: ctx.accountServiceUrl },
      { subject, camp, token: ctx.entitlementsToken, timeoutMs: ctx.entitlementsTimeoutMs },
    )
    if (granted) {
      await dbRun(db, `update "user" set "entitlement_camp" = ? where "id" = ?`, [camp, userId])
    }
  }

  /**
   * A handle write names the key the name was reserved under. The session cookie is shared by every
   * tab of this origin and can be replaced between the reservation and this write, so a session
   * whose user does not own `bootstrapAddress` is refused (409) rather than given the name, and the
   * answer is the user the name was bound to, so the client never re-reads a session that may have
   * moved again. The handle itself is bound by the reserve proxy on the claim server's 200; a write
   * naming any other handle is refused (409), so a user's handle is only ever a tag the claim server
   * reserved for their key. Writes without a handle (the contact email) pass through to better-auth
   * untouched.
   */
  app.post("/api/auth/update-user", async (c, next) => {
    const body = (await c.req.raw
      .clone()
      .json()
      .catch(() => null)) as Record<string, unknown> | null
    if (!body || typeof body !== "object" || !("handle" in body)) return next()
    const { bootstrapAddress, ...rest } = body
    if (typeof bootstrapAddress !== "string" || !isAddress(bootstrapAddress)) {
      throw apiError(400, "A handle write must name the bootstrap address it was reserved under")
    }
    const session = await auth.api.getSession({ headers: c.req.raw.headers })
    if (!session) throw apiError(401, "Unauthorized")
    const owned = await dbGet<{ ok: number }>(
      db,
      `select 1 as "ok" from "walletAddress" where "user_id" = ? and lower("address") = ?`,
      [session.user.id, bootstrapAddress.toLowerCase()],
    )
    if (!owned) throw apiError(409, "The session belongs to a different key")
    const reserved = await reservedHandle(db, session.user.id)
    if (!reserved || reserved !== rest.handle) {
      throw apiError(409, "The handle does not match the reserved name")
    }
    const written = await auth.handler(
      new Request(c.req.raw.url, {
        method: "POST",
        headers: c.req.raw.headers,
        body: JSON.stringify(rest),
      }),
    )
    if (!written.ok) return written
    const bound = await auth.api.getSession({ headers: c.req.raw.headers })
    if (!bound) throw apiError(401, "Unauthorized")
    const res = c.json({ user: bound.user })
    for (const cookie of written.headers.getSetCookie()) res.headers.append("set-cookie", cookie)
    return res
  })

  app.all("/api/auth/*", (c) => auth.handler(c.req.raw))

  /**
   * Reserves a name through the claim server (registration-fee.md; src/api/registration.ts). No
   * session required — the request is authenticated by the caller's own bootstrap-key signature,
   * the same credential account-service's gate checks, which is also what lets `keyId` name the
   * campaign user the reservation is recorded for. A 200 binds the handle to that user and credits
   * their inviter (src/api/reservations.ts); any refusal is relayed with nothing written, so a
   * referral stays pending until a reserve succeeds. The relayed status never changes on a
   * recording failure: the reservation exists in the claim server regardless, and a client retry
   * would burn one of its claim attempts; `/api/registration/reservation` records it from the
   * claim server's ledger instead.
   */
  app.post("/api/registration/reserve", async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      keyId?: unknown
      nameHash?: unknown
      userAddress?: unknown
      handle?: unknown
    } | null
    const keyId = typeof body?.keyId === "string" ? body.keyId : ""
    const handle = typeof body?.handle === "string" ? body.handle : ""
    const result = await proxyReserveName(
      { accountServiceUrl: ctx.accountServiceUrl, trustedProxyToken: ctx.trustedProxyToken },
      {
        keyId,
        nameHash: typeof body?.nameHash === "string" ? body.nameHash : "",
        userAddress: typeof body?.userAddress === "string" ? body.userAddress : "",
        handle,
        ensDomain: ctx.ensDomain,
        signature: c.req.header(BOOTSTRAP_SIGNATURE_HEADER),
        viewerAddress: clientAddress(c, originTrust),
      },
    )
    if (result.status >= 200 && result.status < 300) {
      const hold = (result.body as { hold?: { deadline?: unknown } } | null)?.hold?.deadline
      try {
        const recorded = await recordReservation(db, {
          keyId,
          handle,
          holdDeadline: typeof hold === "string" ? hold : undefined,
        })
        if (recorded?.inviterId) await syncEntitlement(recorded.inviterId)
      } catch (error) {
        console.error("[registration] recording the reservation failed:", error)
      }
    }
    if (result.retryAfterSec !== undefined) {
      c.header("Retry-After", String(result.retryAfterSec))
    }
    return c.json(result.body as object, result.status as ContentfulStatusCode)
  })

  /**
   * Records a reservation the claim server holds but the campaign never wrote (a reserve whose
   * recording failed after the claim server's 200), without another `/domain/sign`. Same
   * authentication as reserve: the key's own signature, here over account-service's timestamped
   * reservation preimage, which its gate verifies before it lists the names that key claimed. The
   * handle is bound only when the claim server holds the name for the key with a signed claim
   * (`issued`), and the record ends when that hold does, so a recovery days after the reserve
   * never outlives the claim server's hold. A hold whose sign failed is listed too, and stays
   * pending here as its refused reserve did.
   */
  app.post("/api/registration/reservation", async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      keyId?: unknown
      timestamp?: unknown
      handle?: unknown
    } | null
    const keyId = typeof body?.keyId === "string" ? body.keyId : ""
    const handle = typeof body?.handle === "string" ? body.handle : ""
    if (!isBareTag(handle)) throw apiError(400, "handle must be a bare tag, 3-30 chars")
    if (!ctx.ensDomain) throw apiError(400, "ensDomain is not configured")
    const result = await proxyReservationLookup(
      { accountServiceUrl: ctx.accountServiceUrl, trustedProxyToken: ctx.trustedProxyToken },
      {
        keyId,
        timestamp: typeof body?.timestamp === "number" ? body.timestamp : NaN,
        signature: c.req.header(BOOTSTRAP_SIGNATURE_HEADER),
        viewerAddress: clientAddress(c, originTrust),
      },
    )
    if (result.status < 200 || result.status >= 300) {
      if (result.retryAfterSec !== undefined) {
        c.header("Retry-After", String(result.retryAfterSec))
      }
      return c.json(result.body as object, result.status as ContentfulStatusCode)
    }
    const issued = (
      result.body as { issued?: { nameHash?: unknown; hold?: { deadline?: unknown } }[] } | null
    )?.issued
    const nameHash = namehash(`${handle}.${ctx.ensDomain}`)
    const entry = Array.isArray(issued)
      ? issued.find((i) => String(i?.nameHash).toLowerCase() === nameHash)
      : undefined
    if (!entry) throw apiError(409, "The claim server issued no claim of this name to the key")
    const deadline = entry.hold?.deadline
    const recorded = await recordReservation(db, {
      keyId,
      handle,
      holdDeadline: typeof deadline === "string" ? deadline : undefined,
    })
    if (!recorded) throw apiError(404, "No campaign user signs in with this key")
    if (recorded.inviterId) await syncEntitlement(recorded.inviterId)
    return c.json({ handle })
  })

  app.get("/api/registration/account", async (c) => {
    const result = await proxyPredictAccount(
      { accountServiceUrl: ctx.accountServiceUrl },
      { bootstrap: c.req.query("bootstrap") ?? "" },
    )
    return c.json(result.body as object, result.status as ContentfulStatusCode)
  })

  /**
   * The session user's handle and the account their tag registers to: the OxideAccount predicted
   * for the key they sign in with. The queue page matches it against the Registry's owner before
   * it hands a registered tag to the wallet.
   */
  app.get("/api/registration/owner", async (c) => {
    const userId = await requireUserId(c)
    const handle = await reservedHandle(db, userId)
    const bootstrap = await subjectAddress(db, userId)
    if (!handle || !bootstrap) throw apiError(404, "No reserved tag for this session")
    const result = await proxyPredictAccount(
      { accountServiceUrl: ctx.accountServiceUrl },
      { bootstrap },
    )
    if (result.status !== 200) {
      return c.json(result.body as object, result.status as ContentfulStatusCode)
    }
    const account = (result.body as { account?: unknown } | null)?.account ?? null
    return c.json({ handle, account })
  })

  /** Proactive availability of a bare tag (registration-fee.md; src/api/registration.ts). No
   * session or signature — reads the name's global policy state so the UI can warn before the
   * passkey ceremony. Relays account-service's `{ status }` and HTTP code; an unshipped endpoint
   * answers `{ status: "unknown" }` and an unreachable one a 503, both "unknown" to the client. */
  app.get("/api/registration/available", async (c) => {
    const result = await proxyCheckAvailability(
      { accountServiceUrl: ctx.accountServiceUrl, trustedProxyToken: ctx.trustedProxyToken },
      {
        handle: c.req.query("handle") ?? "",
        ensDomain: ctx.ensDomain,
        viewerAddress: clientAddress(c, originTrust),
      },
    )
    return c.json(result.body as object, result.status as ContentfulStatusCode)
  })

  /** The current trust-anchor root, never cached: the client names the leaf-hash artifact with it
   * (a static file, not served from here), compares it on every page load and again right after the
   * wallet signs, rebuilding its checker when a deploy rotated the tree. */
  app.get("/api/eligibility/root", (c) => {
    c.header("Cache-Control", "no-store")
    return c.json({ root: ELIGIBILITY_ROOT })
  })

  /** Categories the signed-in user has already claimed (cross-device verified state). */
  app.get("/api/eligibility/claims", async (c) => {
    const userId = await requireUserId(c)
    return c.json({ categories: await claimedCategories(db, userId) })
  })

  /** Whether a (category, nullifier) pair is already burned. The client computes the nullifier
   * right after the wallet signs and asks here BEFORE spending ~a minute proving; the claim
   * endpoint re-checks regardless. Signed-in only, and nullifiers are unguessable (Poseidon of
   * the signature), so this is not an existence oracle. */
  app.get("/api/eligibility/claimed", async (c) => {
    await requireUserId(c)
    const category = Number(c.req.query("category"))
    const nullifier = c.req.query("nullifier") ?? ""
    if (!ELIGIBILITY_CATEGORIES.includes(category) || !/^0x[0-9a-fA-F]+$/.test(nullifier)) {
      throw apiError(400, "Expected category (1 or 2) and nullifier (hex)")
    }
    const canonical = toHex(BigInt(nullifier), { size: 32 })
    return c.json({ claimed: await claimExists(db, category, canonical) })
  })

  /**
   * Records a client-side eligibility proof. The browser sends only the proof, the Merkle root,
   * the nullifier, and the claimed category, never the ETH address. The proof is verified against
   * the server's own root, then the (category, nullifier) pair is burned; a repeat claim of the
   * same pair verifies but awards nothing.
   */
  app.post("/api/eligibility/claim", async (c) => {
    const userId = await requireUserId(c)
    const body = (await c.req.json().catch(() => null)) as {
      proof?: unknown
      merkleRoot?: unknown
      nullifier?: unknown
      category?: unknown
    } | null

    const proof = typeof body?.proof === "string" ? body.proof : ""
    const merkleRoot = typeof body?.merkleRoot === "string" ? body.merkleRoot : ""
    const nullifier = typeof body?.nullifier === "string" ? body.nullifier : ""
    const category = body?.category
    const isHex = (v: string) => /^0x[0-9a-fA-F]+$/.test(v)
    if (
      !isHex(proof) ||
      !isHex(merkleRoot) ||
      !isHex(nullifier) ||
      typeof category !== "number" ||
      !ELIGIBILITY_CATEGORIES.includes(category)
    ) {
      throw apiError(400, "Expected proof, merkleRoot, nullifier (hex) and category (1 or 2)")
    }

    // Trust anchor: never verify against a client-supplied root.
    if (BigInt(merkleRoot) !== BigInt(ELIGIBILITY_ROOT)) {
      throw apiError(400, "Merkle root does not match the current eligibility list")
    }

    // Canonical 32-byte form so the dedupe key is unique per field value.
    const canonicalNullifier = toHex(BigInt(nullifier), { size: 32 })

    // A burned pair only exists because an identical proof once verified; replaying it must not
    // consume a full bb.js verification (a 1 GB Lambda invocation an attacker could loop on).
    if (await claimExists(db, category, canonicalNullifier)) {
      return c.json({ awarded: false })
    }

    const publicInputs = eligibilityPublicInputs({
      merkleRoot: ELIGIBILITY_ROOT,
      category,
      nullifier: canonicalNullifier,
    })
    // bb.js throws on malformed proof bytes (vs returning false on a sound-but-wrong proof);
    // both are the client's fault, never a server error.
    const valid = await verifyEligibilityProof(proof as Hex, publicInputs).catch(() => false)
    if (!valid) throw apiError(400, "Invalid proof")

    // One transaction: a crash after the insert alone would burn the nullifier with no flag and
    // no points, and every retry would hit the claimExists short-circuit above.
    const awarded = await dbTransaction(db, async (tx) => {
      const inserted = await insertClaim(tx, {
        userId,
        category,
        nullifier: canonicalNullifier,
        merkleRoot: ELIGIBILITY_ROOT,
        proof,
      })
      if (inserted) {
        await setUserCategoryFlag(tx, userId, category as EligibleAddressCategoryId)
        await awardReward(tx, {
          userId,
          typeId: CATEGORY_REWARD_TYPE[category as EligibleAddressCategoryId],
        })
      }
      return inserted
    })
    if (awarded) await syncEntitlement(userId)
    return c.json({ awarded })
  })

  /** The signed-in user's invite links (one per source type), created on demand for accounts
   * that predate the feature; sign-up normally made them already. */
  app.get("/api/invites/mine", async (c) => {
    const session = await auth.api.getSession({ headers: c.req.raw.headers })
    if (!session) throw apiError(401, "Unauthorized")
    const links = await ensureInviteLinks(db, session.user.id)
    await syncEntitlement(session.user.id)
    const handle = (session.user as { handle?: string | null }).handle ?? null
    const currentKey = handle ? ogImageKey(handle) : null
    const cardPending = links.some((link) => !link.ogImageKey || link.ogImageKey !== currentKey)
    if (cardPending) {
      // Card generation failed at sign-up, predates configuration, or the stored card is an older
      // design; retry off-request.
      await ctx.background.ensureOgImage({ id: session.user.id, handle })
    }
    // The key is derived from the handle, so the card's address is known before it exists. Serving
    // it either way lets the client watch the image store itself rather than re-asking this route;
    // `ogImagePending` below is what says whether the bytes are there yet.
    const cardUrl = currentKey && ctx.og ? ctx.og.publicUrl(currentKey) : null
    return c.json({
      links: links.map((link) => ({
        sourceType: link.sourceType,
        url: `${ctx.inviteBaseUrl}/${link.code}`,
        ogImageUrl: cardUrl,
      })),
      // Whether a card may still arrive; false with OG generation unconfigured, so the client
      // never waits on one.
      ogImagePending: ctx.og !== null && cardPending,
    })
  })

  /** The signed-in user's admission state (src/api/rewards.ts) plus their credited referral
   * count, so the queue screens can flip to "3 of 3" on the poll rather than on a reload. */
  app.get("/api/admission", async (c) => {
    const userId = await requireUserId(c)
    await syncEntitlement(userId)
    const state = await admissionState(db, userId)
    // Sessions cascade away with their user row; reaching here without one is a delete race.
    if (!state) throw apiError(404, "Unknown user")
    const friendsReserved = await creditedReferrals(db, userId)
    c.header("Cache-Control", "private, no-store")
    return c.json({ ...state, friendsReserved })
  })

  /** Admission by key (src/api/admissionVerify.ts): signature-authenticated and cookie-free, so it
   * is CORS-open for the wallet origin. One address spends this bucket from the campaign's own
   * sign-in (one call per candidate key), the wallet's campaign anchor and its admission check, so
   * it is sized for a few retries of all three inside a minute; the signature bounds who can ask. */
  app.use("/api/admission/verify", cors())
  app.use(
    "/api/admission/verify",
    limiter.limit("admission-verify", { limit: 30, windowMs: MINUTE }),
  )
  app.post("/api/admission/verify", async (c) => {
    const req = parseAdmissionVerifyRequest(await c.req.json().catch(() => null))
    if (!req) throw apiError(400, "Invalid admission verify payload")
    const result = await verifyAdmissionByAddress(db, req)
    if (result.kind === "unauthorized") throw apiError(401, "Unauthorized")
    if (result.kind === "unknown-address") throw apiError(404, "Unknown address")
    c.header("Cache-Control", "private, no-store")
    return c.json(result.state)
  })

  /**
   * Dev-only, and never mounted on the deployed API: the dev panel's off-waitlist toggle. The
   * wallet decides entry from the database (POST /api/admission/verify), so the switch has to
   * land there rather than in client state alone.
   */
  if (ctx.localDev) {
    app.post("/api/dev/admission", async (c) => {
      const userId = await requireUserId(c)
      const granted = ((await c.req.json().catch(() => null)) as { granted?: unknown } | null)
        ?.granted
      if (typeof granted !== "boolean") throw apiError(400, "granted must be a boolean")
      await setAccessGranted(db, userId, granted)
      const state = await admissionState(db, userId)
      if (!state) throw apiError(404, "Unknown user")
      return c.json(state)
    })
  }

  /** Client-asserted reward actions (share on X); the rest are awarded server-side. */
  app.post("/api/actions/:action", async (c) => {
    const userId = await requireUserId(c)
    const action = c.req.param("action") as RewardActionTypeId
    if (!CLIENT_ASSERTED_ACTIONS.includes(action)) throw apiError(400, "Unknown action")
    const awarded = await awardReward(db, { userId, typeId: action })
    return c.json({ awarded })
  })

  /** The VAPID public key browsers subscribe with; 404 while push is unconfigured, which the
   * client treats as "fall back to permission-only". */
  app.get("/api/push/public-key", (c) => {
    if (!ctx.pushPublicKey) throw apiError(404, "Push not configured")
    return c.json({ publicKey: ctx.pushPublicKey })
  })

  /** Stores the browser's push subscription (upsert by endpoint) and awards the
   * enable-push-notifications reward; the reward is server-verified here, not client-asserted. */
  app.post("/api/push/subscriptions", async (c) => {
    const userId = await requireUserId(c)
    const body = (await c.req.json().catch(() => null)) as unknown
    if (!isValidSubscription(body)) throw apiError(400, "Invalid subscription payload")
    await savePushSubscription(db, userId, body, c.req.header("user-agent") ?? null)
    await awardReward(db, { userId, typeId: "enable-push-notifications" })
    return c.json({ ok: true })
  })

  /** Self-reported receipts from the service worker (public/push-sw.js): delivered on show,
   * clicked, dismissed. No session: the receipt can outlive the sign-in (push keeps working
   * after sign-out), so possession of the unguessable notification id is the authorization.
   * The response never distinguishes recorded / repeat / unknown id, so the endpoint is not an
   * existence oracle and the worker never retries. */
  app.post("/api/push/receipts", async (c) => {
    const body = (await c.req.json().catch(() => null)) as { id?: unknown; event?: unknown } | null
    const id = typeof body?.id === "string" ? body.id : ""
    const event = body?.event
    if (!id || id.length > 64 || !isPushReceiptEvent(event)) {
      throw apiError(400, "Expected id and event (delivered | clicked | dismissed)")
    }
    await recordPushReceipt(db, id, event)
    return c.json({ ok: true })
  })

  const reminderDeps: ReminderDeps = {
    mailer: ctx.reminderMailer,
    events: ctx.serverEvents,
    siteUrl: ctx.siteUrl,
  }

  /** The signed-in user's saved contact address, for the reminder sheet; get-session never carries
   * it. */
  app.get("/api/reminders", async (c) => {
    const userId = await requireUserId(c)
    return c.json({ contactEmail: await reminderContactEmail(db, userId) })
  })

  /** Turns reminder emails on for the signed-in user's reservation and sends the confirmation
   * (ULT-1048). The browser's IANA zone rides along so the emails quote the deadline in the
   * user's local time. */
  app.post("/api/reminders", async (c) => {
    const userId = await requireUserId(c)
    const body = (await c.req.json().catch(() => null)) as { timezone?: unknown } | null
    const timezone = typeof body?.timezone === "string" ? body.timezone : null
    const result = await enableReminders(db, reminderDeps, userId, timezone)
    if (result.kind === "no-email") {
      throw apiError(409, "Add a contact email before turning on reminders")
    }
    if (result.kind === "no-reservation") throw apiError(409, "Reminders need a reserved tag")
    return c.json({
      enabled: true,
      confirmationSent: result.kind === "enabled" ? result.confirmationSent : false,
      alreadyOn: result.kind === "already-on",
    })
  })

  /**
   * Opt-out from the emails' footer link and List-Unsubscribe header. Sessionless — possession of
   * the unguessable token is the authorization — and the answer never distinguishes recorded /
   * repeat / unknown token, so the route is not a token oracle. Only POST opts out: the RFC 8058
   * one-click form mail clients send, or the button on the page GET renders. A link scanner that
   * follows the footer link changes nothing.
   */
  app.get("/api/reminders/unsubscribe", (c) => {
    const token = encodeURIComponent(c.req.query("token") ?? "")
    const action = escapeHtml(`/api/reminders/unsubscribe?token=${token}`)
    return c.html(
      reminderPage(
        "Turn off reminder emails?",
        `<p style="color:#9a9aa2">You will stop getting reminders about your reserved tag.</p>
<form method="post" action="${action}"><button type="submit" style="padding:12px 24px;border:0;border-radius:999px;background:#fdfdfd;color:#111114;font:inherit;font-weight:600;cursor:pointer">Turn off reminders</button></form>`,
      ),
    )
  })
  app.post("/api/reminders/unsubscribe", async (c) => {
    await unsubscribeReminders(db, c.req.query("token") ?? "")
    const remindersOn = escapeHtml(remindersOnUrl(ctx.siteUrl))
    return c.html(
      reminderPage(
        "Reminder emails are off",
        `<p style="color:#9a9aa2">You can turn them back on any time from the CLAIM TAG BEFORE pill on your reservation, or <a href="${remindersOn}" style="color:#fdfdfd">turn them on now</a> in the browser you reserved your tag in.</p>`,
      ),
    )
  })

  /** The wallet reports a confirmed claim (core's `campaignTagClaimedPreimage`): signature-
   * authenticated and cookie-free like /api/admission/verify, so it is CORS-open for the wallet
   * origin and passes the curtain. Stamping tag_claimed_at stops the tag's expiry reminder. */
  app.use("/api/registration/claimed", cors())
  app.use(
    "/api/registration/claimed",
    limiter.limit("tag-claimed", { limit: 10, windowMs: MINUTE }),
  )
  app.post("/api/registration/claimed", async (c) => {
    const req = parseTagClaimedRequest(await c.req.json().catch(() => null))
    if (!req) throw apiError(400, "Invalid tag-claimed payload")
    const result = await verifyAndRecordTagClaimed(db, req)
    if (result.kind === "unauthorized") throw apiError(401, "Unauthorized")
    if (result.kind === "unknown-address") throw apiError(404, "Unknown address")
    if (result.kind === "handle-mismatch") {
      throw apiError(409, "The handle does not match the reserved name")
    }
    return c.json({ ok: true })
  })

  /**
   * The invite landing page: records the visit (once per visitor per day, never a self-declared
   * bot's), drops the attribution cookie, and serves OG meta tags (crawlers read these; the
   * per-link card is the og:image, the static site card the fallback) with an instant redirect to
   * the main site for humans. Unknown codes and tags redirect
   * without tracking. Mounted twice: /invite/:code is the public path (the Vercel rewrite and both
   * invite-domain edges target it, for the coded and the @tag form alike), and
   * /api/invite-visit/:code keeps the pre-AWS URL working.
   */
  const inviteVisit = async (c: Context) => {
    const segment = c.req.param("code") ?? ""
    // The public form of the link is invite.zk.money/@{tag}: the prefix decides the lookup, so a
    // tag that spells a code (or a code that spells a tag) never credits the other owner. A tag
    // resolves to its owner's general-invite link, so attribution still rides the coded cookie.
    const tag = inviteTagFromPath(segment)
    const link = tag
      ? await findInviteByHandle(db, tag)
      : INVITE_CODE_RE.test(segment)
      ? await findInviteByCode(db, segment)
      : null
    const siteUrl = requestSiteUrl(c, ctx)
    if (!link) return c.redirect(siteUrl, 302)

    const header = (name: string) => c.req.header(name) ?? null
    const locationHeader = (cloudFrontHeader: string, vercelHeader: string) => {
      const value = header(cloudFrontHeader) ?? header(vercelHeader)
      if (!value) return null
      try {
        return decodeURIComponent(value)
      } catch {
        return value
      }
    }
    await recordInviteVisit(
      db,
      link.id,
      {
        ip: clientAddress(c, originTrust),
        userAgent: header("user-agent"),
        referer: header("referer"),
        acceptLanguage: header("accept-language"),
        country: locationHeader("cloudfront-viewer-country", "x-vercel-ip-country"),
        city: locationHeader("cloudfront-viewer-city", "x-vercel-ip-city"),
      },
      ctx.rateLimitPepper,
    ).catch((error) => console.error("invite visit tracking failed:", error))

    setCookie(c, INVITE_COOKIE_NAME, link.code, {
      path: "/",
      maxAge: INVITE_COOKIE_MAX_AGE_SECONDS,
      sameSite: "Lax",
      httpOnly: true,
      secure: siteUrl.startsWith("https://"),
      domain: ctx.inviteCookieDomain,
    })

    // The ?invite param is the cross-host fallback: when the cookie above cannot span the invite
    // and app hosts, the app sets its own first-party cookie from it (src/invites.ts).
    const target = `${siteUrl}/?invite=${link.code}`
    // The owner's current card, the static site card otherwise; crawlers get a full large-image
    // preview either way. A missing or outdated card renders here, so the first crawl after a
    // design change can already carry the new one.
    const handle = ctx.og ? await inviteOwnerHandle(db, link) : null
    const currentKey = handle ? ogImageKey(handle) : null
    let cardKey = link.ogImageKey === currentKey ? currentKey : null
    if (!cardKey && currentKey && link.userId) {
      const owner = { id: link.userId, handle }
      cardKey = await ensureOgImageWithin(
        db,
        ctx.og,
        ctx.background,
        owner,
        OG_VISIT_WAIT_MS,
      ).catch((error) => {
        console.error("invite card refresh failed:", error)
        return null
      })
    }
    const card =
      cardKey && ctx.og
        ? {
            url: ctx.og.publicUrl(cardKey),
            width: OG_IMAGE_WIDTH,
            height: OG_IMAGE_HEIGHT,
            alt: `I reserved my zk.money tag: @${handle}.zk.money`,
          }
        : { url: `${siteUrl.replace(/\/$/, "")}/og.png`, ...SITE_CARD }
    return c.html(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>You&rsquo;re invited to zk.money</title>
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta property="og:site_name" content="zk.money" />
<meta property="og:title" content="You&rsquo;re invited to zk.money" />
<meta property="og:description" content="Private payments with public tags. Reserve your zk.money tag." />
<meta property="og:type" content="website" />
<meta property="og:url" content="${escapeHtml(`${ctx.inviteBaseUrl}/${link.code}`)}" />
<meta property="og:image" content="${escapeHtml(card.url)}" />
<meta property="og:image:width" content="${card.width}" />
<meta property="og:image:height" content="${card.height}" />
<meta property="og:image:type" content="image/png" />
<meta property="og:image:alt" content="${escapeHtml(card.alt)}" />
<meta name="twitter:card" content="summary_large_image" />
<meta name="twitter:image" content="${escapeHtml(card.url)}" />
<meta http-equiv="refresh" content="0;url=${escapeHtml(target)}" />
</head>
<body>
<p>Taking you to <a href="${escapeHtml(target)}">zk.money</a>&hellip;</p>
<script>location.replace(${JSON.stringify(target)})</script>
</body>
</html>
`)
  }
  app.get("/invite/:code", inviteVisit)
  app.get("/api/invite-visit/:code", inviteVisit)

  /** Serves cards from the local disk store (the dev stand-in for S3; production serves from the
   * bucket URL and this route stays 404). */
  app.get("/api/og-images/*", async (c) => {
    const dir = ctx.ogImagesDir
    const key = c.req.path.slice("/api/og-images/".length)
    if (!dir || !OG_KEY_RE.test(key)) throw apiError(404, "Not found")
    const bytes = await readFile(join(dir, key)).catch(() => null)
    if (!bytes) throw apiError(404, "Not found")
    return c.body(new Uint8Array(bytes), 200, {
      "content-type": "image/png",
      "cache-control": "public, max-age=300",
    })
  })

  return app
}
