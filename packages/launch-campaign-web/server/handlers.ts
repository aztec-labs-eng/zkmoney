// All /api route handlers; the apiRoutes table in server/app.ts mounts them.
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import {
  createError,
  defineEventHandler,
  getRequestHeader,
  getRouterParam,
  readBody,
  sendRedirect,
  setCookie,
  setHeader,
  toWebRequest,
} from "h3"
import {
  INVITE_CODE_RE,
  INVITE_COOKIE_MAX_AGE_SECONDS,
  INVITE_COOKIE_NAME,
  OG_IMAGE_HEIGHT,
  OG_IMAGE_WIDTH,
} from "../lib/invite/constants"
import { CLIENT_ASSERTED_ACTIONS, type RewardActionTypeId } from "../lib/rewards/constants"
import { requireUserId, useAuth, useCampaign } from "./auth"
import { useDb } from "./eligibility"
import {
  ensureInviteLinks,
  ensureOgImageInBackground,
  findInviteByCode,
  recordInviteVisit,
} from "./invites"
import { isValidSubscription, savePushSubscription } from "./push"
import { awardReward, listRewardActions, totalPoints } from "./rewards"

export const authCatchall = defineEventHandler((event) => {
  return useAuth(event).handler(toWebRequest(event))
})

export const meGet = defineEventHandler(async (event) => {
  const session = await useAuth(event).api.getSession({ headers: event.headers })
  if (!session) throw createError({ statusCode: 401, statusMessage: "Unauthorized" })
  return {
    user: session.user,
    session: {
      id: session.session.id,
      createdAt: session.session.createdAt,
      expiresAt: session.session.expiresAt,
    },
  }
})

/** The signed-in user's invite links (one per source type), created on demand for accounts that
 * predate the feature; sign-up normally made them already. */
export const invitesMineGet = defineEventHandler(async (event) => {
  const session = await useAuth(event).api.getSession({ headers: event.headers })
  if (!session) throw createError({ statusCode: 401, statusMessage: "Unauthorized" })
  const db = useDb(event)
  const campaign = useCampaign(event)
  const links = await ensureInviteLinks(db, session.user.id)
  if (links.some((link) => !link.ogImageKey)) {
    // Card generation failed at sign-up (or predates configuration); retry off-request.
    const handle = (session.user as { handle?: string | null }).handle ?? null
    ensureOgImageInBackground(db, campaign.og, { id: session.user.id, handle })
  }
  return {
    links: links.map((link) => ({
      code: link.code,
      sourceType: link.sourceType,
      url: `${campaign.inviteBaseUrl}/${link.code}`,
      ogImageUrl: link.ogImageKey && campaign.og ? campaign.og.publicUrl(link.ogImageKey) : null,
    })),
  }
})

/** Public, read-only invite lookup; never records a visit. */
export const inviteInfoGet = defineEventHandler(async (event) => {
  const code = getRouterParam(event, "code") ?? ""
  const link = INVITE_CODE_RE.test(code) ? await findInviteByCode(useDb(event), code) : null
  if (!link) throw createError({ statusCode: 404, statusMessage: "Unknown invite" })
  return { code: link.code, sourceType: link.sourceType }
})

const escapeHtml = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  )

/**
 * The invite landing page: records the visit, drops the attribution cookie, and serves OG meta
 * tags (crawlers read these; the per-link card is the og:image) with an instant redirect to the
 * main site for humans. Unknown codes redirect without tracking.
 */
export const inviteVisitGet = defineEventHandler(async (event) => {
  const campaign = useCampaign(event)
  const db = useDb(event)
  const code = getRouterParam(event, "code") ?? ""
  const link = INVITE_CODE_RE.test(code) ? await findInviteByCode(db, code) : null
  if (!link) return sendRedirect(event, campaign.siteUrl, 302)

  const header = (name: string) => getRequestHeader(event, name) ?? null
  await recordInviteVisit(db, link.id, {
    ip:
      header("x-real-ip") ??
      header("x-forwarded-for")?.split(",")[0]?.trim() ??
      event.node.req.socket?.remoteAddress ??
      null,
    userAgent: header("user-agent"),
    referer: header("referer"),
    acceptLanguage: header("accept-language"),
    country: header("x-vercel-ip-country"),
    city: header("x-vercel-ip-city"),
  }).catch((error) => console.error("invite visit tracking failed:", error))

  setCookie(event, INVITE_COOKIE_NAME, link.code, {
    path: "/",
    maxAge: INVITE_COOKIE_MAX_AGE_SECONDS,
    sameSite: "lax",
    httpOnly: true,
    secure: campaign.siteUrl.startsWith("https://"),
    domain: campaign.inviteCookieDomain,
  })

  // The ?invite param is the cross-host fallback: when the cookie above cannot span the invite
  // and app hosts, the app sets its own first-party cookie from it (src/invites.ts).
  const target = `${campaign.siteUrl}/?invite=${link.code}`
  const ogImageUrl = link.ogImageKey && campaign.og ? campaign.og.publicUrl(link.ogImageKey) : null
  setHeader(event, "content-type", "text/html; charset=utf-8")
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>You&rsquo;re invited to zk.money</title>
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta property="og:title" content="You&rsquo;re invited to zk.money" />
<meta property="og:description" content="Private payments with public tags. Join the waitlist for the new zk.money." />
<meta property="og:type" content="website" />
<meta property="og:url" content="${escapeHtml(`${campaign.inviteBaseUrl}/${link.code}`)}" />
${
  ogImageUrl
    ? `<meta property="og:image" content="${escapeHtml(ogImageUrl)}" />
<meta property="og:image:width" content="${OG_IMAGE_WIDTH}" />
<meta property="og:image:height" content="${OG_IMAGE_HEIGHT}" />
<meta name="twitter:card" content="summary_large_image" />
<meta name="twitter:image" content="${escapeHtml(ogImageUrl)}" />`
    : `<meta name="twitter:card" content="summary" />`
}
<meta http-equiv="refresh" content="0;url=${escapeHtml(target)}" />
</head>
<body>
<p>Taking you to <a href="${escapeHtml(target)}">zk.money</a>&hellip;</p>
<script>location.replace(${JSON.stringify(target)})</script>
</body>
</html>
`
})

// Exactly one path segment under og/, so the key can never traverse out of the store directory.
const OG_KEY_RE = /^og\/[a-z0-9_.-]{1,64}\.png$/

/** Serves cards from the local disk store (the dev stand-in for S3; production serves from the
 * bucket URL and this route stays 404). */
export const ogImageGet = defineEventHandler(async (event) => {
  const dir = useCampaign(event).ogImagesDir
  const key = getRouterParam(event, "_") ?? ""
  if (!dir || !OG_KEY_RE.test(key)) {
    throw createError({ statusCode: 404, statusMessage: "Not found" })
  }
  const bytes = await readFile(join(dir, key)).catch(() => null)
  if (!bytes) throw createError({ statusCode: 404, statusMessage: "Not found" })
  setHeader(event, "content-type", "image/png")
  setHeader(event, "cache-control", "public, max-age=300")
  return bytes
})

/** The VAPID public key browsers subscribe with; 404 while push is unconfigured, which the
 * client treats as "fall back to permission-only". */
export const pushPublicKeyGet = defineEventHandler((event) => {
  const publicKey = useCampaign(event).pushPublicKey
  if (!publicKey) throw createError({ statusCode: 404, statusMessage: "Push not configured" })
  return { publicKey }
})

/** Stores the browser's push subscription (upsert by endpoint) and awards the
 * enable-push-notifications reward; the reward is server-verified here, not client-asserted. */
export const pushSubscribePost = defineEventHandler(async (event) => {
  const userId = await requireUserId(event)
  const body = (await readBody(event).catch(() => null)) as unknown
  if (!isValidSubscription(body)) {
    throw createError({ statusCode: 400, statusMessage: "Invalid subscription payload" })
  }
  const db = useDb(event)
  await savePushSubscription(db, userId, body, getRequestHeader(event, "user-agent") ?? null)
  const awarded = await awardReward(db, { userId, typeId: "enable-push-notifications" })
  return { ok: true, awarded }
})

/** Client-asserted reward actions (share on X); the rest are awarded server-side. */
export const actionPost = defineEventHandler(async (event) => {
  const userId = await requireUserId(event)
  const action = getRouterParam(event, "action") as RewardActionTypeId
  if (!CLIENT_ASSERTED_ACTIONS.includes(action)) {
    throw createError({ statusCode: 400, statusMessage: "Unknown action" })
  }
  const awarded = await awardReward(useDb(event), { userId, typeId: action })
  return { awarded }
})

/** The signed-in user's reward actions and point total (the queue position input). */
export const rewardsGet = defineEventHandler(async (event) => {
  const userId = await requireUserId(event)
  const actions = await listRewardActions(useDb(event), userId)
  return { actions, totalPoints: totalPoints(actions) }
})
