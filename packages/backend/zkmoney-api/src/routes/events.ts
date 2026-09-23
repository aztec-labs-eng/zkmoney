import { Router } from "express"
import rateLimit from "express-rate-limit"
import { z } from "zod"

import type { Pool } from "../db/pool.js"
import type { PosthogForwarder } from "../posthog/forwarder.js"

/** Lenient by design: unknown event names land anyway; SQL filters later. */
export const EventSchema = z.object({
  event: z.string().min(1).max(64),
  session_id: z.string().max(64).optional(),
  platform: z.string().max(32).optional(),
  // 64 chars: deployed builds bake the full 40-char commit SHA, not a semver.
  app_version: z.string().max(64).optional(),
  props: z.record(z.string(), z.unknown()).optional(),
})

/**
 * Outbound allowlist. Ingest stays lenient (unknown events land in Postgres, which we control and
 * can purge), but the PostHog copy is a third-party export: only known wallet events leave, and
 * only with properties fitting the per-key schema below — an address, tag, fragment, or free-text
 * blob POSTed by a buggy or hostile client never reaches PostHog. Mirrors the `AnalyticsEvent`
 * union in packages/web-wallet/src/lib/analytics.ts; a new wallet event must be added here to
 * forward.
 */
export const FORWARDED_EVENTS: ReadonlySet<string> = new Set([
  "pxe_boot_completed",
  "pxe_boot_failed",
  "tx_timing",
  "onboarding_started",
  "onboarding_handle_checked",
  "onboarding_account_created",
  "onboarding_tag_claimed",
  "onboarding_tag_custody",
  "onboarding_oxide_stage",
  "onboarding_completed",
  "action_failed",
  "screening_blocked",
  "send_contact_selected",
  "send_amount_confirmed",
  "send_submitted",
  "paylink_create_opened",
  "paylink_create_amount_confirmed",
  "paylink_create_submitted",
  "paylink_visitor_chose",
  "request_created",
  "request_opened",
  "request_paid",
  "request_declined",
  "proving_cancelled",
  "proving_abandoned",
  "proving_leave_prompted",
  "retry_clicked",
  "withdraw_opened",
  "withdraw_confirmed",
  "withdraw_submitted",
  "withdraw_finalization_ready",
  "withdraw_finalized",
  "withdrawal_self_finalized",
  "withdrawal_swap_executed",
  "withdrawal_swap_recovered",
  "deposit_sheet_opened",
  "deposit_address_shown",
  "address_resolve_started",
  "deposit_resolve_stage",
  "address_resolve_succeeded",
  "address_resolve_failed",
  "address_published",
  "address_publish_failed",
  "deposit_funded",
  "deposit_swept",
  "deposit_self_swept",
  "deposit_recovered",
  // paylink-web's identifier-free landing beacon.
  "paylink_landing_view",
  // launch-campaign-web's identifier-free waitlist funnel (ULT-774).
  "campaign_landing_view",
  "campaign_name_checked",
  "campaign_reserve_started",
  "campaign_reserved",
  "campaign_reserve_failed",
  "campaign_queue_viewed",
  "campaign_granted_seen",
  "campaign_launch_app_clicked",
  // Campaign crossing + admission gate + registration deposit (ULT-777).
  "admission_checked",
  "registration_terms_accepted",
  "registration_deposit_shown",
  "registration_deposit_funded",
  "registration_deposit_swept",
  "registration_lapsed",
  // Find my passkey by tag: the L1 read found the tag's credential.
  "passkey_by_tag_lookup_resolved",
])

type ForwardedPropSpec =
  | { kind: "bool" }
  /** Rounded non-negative integer (durations, counts). */
  | { kind: "int" }
  | { kind: "enum"; values: ReadonlySet<string> }

const enumOf = (...values: string[]): ForwardedPropSpec => ({
  kind: "enum",
  values: new Set(values),
})
const BOOL: ForwardedPropSpec = { kind: "bool" }
const INT: ForwardedPropSpec = { kind: "int" }

/**
 * Positive per-key export schema: every prop the wallet's `fireEvent` call sites emit, bound to
 * its actual value domain — closed enums throughout; no open string channel exists. A key not
 * listed — or a value outside its domain — reaches Postgres (full fidelity, under our control)
 * but never PostHog. A new wallet prop or value must be added here to forward. Sources:
 * packages/web-wallet/src/lib/analytics.ts (buckets, codes, viewport), txTimingAnalytics.ts
 * (phases, status, BenchmarkFlow), the per-flow stage unions, the useAsyncAction names, and the
 * landing beacon.
 */
export const FORWARDED_PROPS: Readonly<Record<string, ForwardedPropSpec>> = {
  // Every useAsyncAction name and explicit action_failed action in the wallet source.
  action: enumOf(
    // ULT-777: the campaign admission verify.
    "admission_check",
    "check_pending",
    "claim_tag",
    "contact:request",
    "contact:request-cancel",
    "contact:send",
    "create_account",
    "deposit:facts",
    "deposit:recover",
    "deposit:self-sweep",
    "deposit:send",
    "deposit:sync",
    // Returning-user passkey entry (EnterAppScreen); distinct from the onboarding hand-off's enter_passkey.
    "enter",
    // The pinned sign-in behind "Find my passkey by tag" (EnterAppScreen).
    "enter:by-tag",
    "enter_passkey",
    "identity:unlock",
    "paylink:cancel",
    "paylink:claim",
    "paylink:create",
    "paylink:reclaim",
    "paylink:signin",
    "paylink_settle",
    "pending_retry",
    // ULT-777: the feed-side manual registration sweep.
    "registration_deposit",
    "request-link:remove",
    "reregister_check",
    "unlock_access",
    "withdraw:submit",
    "withdrawal:self-finalize",
    "withdrawal:swap-execute",
    "withdrawal:swap-recover",
  ),
  amount_bucket: enumOf("<5", "<10", "<50", "<100", "<500", "<1k", ">=1k", "any"),
  cached: BOOL,
  claim_status: enumOf("reserved", "claimed"),
  code: enumOf(
    "tag_taken",
    "tag_mismatch",
    "signin_cancelled",
    "signin_timeout",
    "popup_blocked",
    "wallet_locked",
    "wallet_not_ready",
    "passkey_no_key_material",
    "passkey_incomplete_creation",
    "state_lost",
    "userop_timeout",
    "userop_reverted",
    "registry_mismatch",
    "key_not_installed",
    "contract_missing",
    "user_not_registered",
    "reservation_lapsed",
    "deposit_below_minimum",
    "note_sync_failed",
    "admission_unreachable",
    // Passkey policy refusals on sign-in (analytics.ts POLICY_REFUSAL_CODES).
    "passkey_wrong_device",
    "passkey_device_bound",
    "passkey_no_wallet",
    "passkey_unsupported_provider",
    "passkey_phone_unreachable",
    // Sign-in prompt closed, and the by-tag outcomes (findPasskeyByTag.ts).
    "passkey_prompt_closed",
    "bytag_tag_not_found",
    "bytag_stale_rollup",
    "bytag_no_key_installed",
    "bytag_key_unreadable",
    "bytag_lookup_failed",
    "bytag_not_reproduced_here",
    "bytag_different_passkey",
    "bytag_inconclusive",
    "bytag_local_copy_wrong_key",
    "passkey_not_on_device",
    "passkey_wrong_credential",
    "registry_unanchored",
    "passkey_key_mismatch",
    "unknown",
    // campaign_reserve_failed (launch-campaign-web, closed set — never free text).
    "taken",
    "blocked",
    "passkey_cancelled",
    "passkey_wrong_device",
    "passkey_device_bound",
    "passkey_no_wallet",
    "passkey_unsupported_provider",
    "passkey_phone_unreachable",
    "retry",
  ),
  choice: enumOf("account", "ethereum"),
  custody_to_confirmed_ms: INT,
  duration_ms: INT,
  deposit_intent: BOOL,
  email_locked: BOOL,
  enclave_ms: INT,
  // onboarding_started's cohort crossing: the campaign hand-off's constant src=campaign label.
  entry: enumOf("campaign", "link", "direct"),
  fee_waived: BOOL,
  flavor: enumOf("direct", "email", "zk"),
  flow: enumOf(
    "send",
    "request",
    "withdraw",
    "deposit",
    // screening_blocked from the recovery/self-sweep modal (DepositExitModal).
    "deposit-exit",
    "paylink-create",
    "paylink-claim",
    "paylink-claim-l1",
    "paylink-reclaim",
    // BenchmarkFlow's refund leg (tx_timing).
    "paylink-refund",
    // proving_leave_prompted over a request link's or a migration's operation.
    "request-link",
    "migration",
    "migration-arrival",
  ),
  fresh: BOOL,
  fulfills_request: BOOL,
  // Connected-wallet send vs an external transfer detected by the funding poll.
  funding: enumOf("wallet", "external"),
  has_claim_link: BOOL,
  kernel_witgen_ms: INT,
  // registration_deposit_shown: which registration schedule the ask was quoted on.
  kind: enumOf("standard", "earned_tag"),
  l1_wait_ms: INT,
  mode: enumOf("create", "enter"),
  // passkey_by_tag_lookup_resolved: the account holds more keys than the one pinned.
  more_keys: BOOL,
  // Whether onboarding_completed ended with a claimed tag; nameless wallets complete without one.
  named: BOOL,
  notes_used: INT,
  // admission_checked ("unreachable" is the wire name for a failed verify transport).
  outcome: enumOf("granted", "queued", "unknown", "unreachable"),
  // campaign_landing_view: the plain landing vs the invite-redirect arrival.
  page: enumOf("landing", "invite"),
  path: enumOf("/claim", "/request"),
  // registration_lapsed: how far the lapsed reservation got ("none" = no pending record).
  phase: enumOf("awaiting_deposit", "funded", "none"),
  pooled: BOOL,
  prev_stage_ms: INT,
  proving_ms: INT,
  // RecoveryReason (DepositExitModal) and SwapExitReason (SwapExitModal), plus the registration
  // self-sweep. `stuck` is shared; the two exits differ on whether the escrow can still fill.
  reason: enumOf("registration", "stuck", "unswappable", "unsweepable"),
  simulation_ms: INT,
  // Time from a withdrawal's L2 confirm to its L1 leg becoming finalizable (withdrawFunnel).
  since_confirm_ms: INT,
  // request events (contact|link) + the campaign acquisition-channel taxonomy (ULT-775;
  // launch-campaign-web lib/traffic-source/constants.ts is the minting rule).
  source: enumOf("contact", "link", "direct", "email", "x-post", "x-ads", "invite"),
  // admission_checked: which surface ran the verify.
  surface: enumOf("gate", "enter", "onboarding"),
  stage: enumOf(
    // Proving flows (signing-in/proving-jwt are the email-claim legs).
    "building",
    "proving",
    "submitting",
    "resolving",
    "signing-in",
    "proving-jwt",
    // deposit_resolve_stage (DepositStage).
    "broadcasting",
    "connecting",
    "minting",
    "sending",
    "awaiting-browser",
    "confirming",
    "done",
    // onboarding_oxide_stage (OxideRegistrationStage).
    "derive",
    "claim",
    "broadcast",
    // paylink_funnel degraded copy (built server-side in paylinkForward, listed for the record).
    "created",
    "link_opened",
    "claimed",
    "refunded",
  ),
  // tx_timing outcomes + campaign_name_checked verdicts.
  status: enumOf("ok", "incomplete", "failed", "available", "taken", "blocked"),
  sync_ms: INT,
  time_to_claim: enumOf("<1h", "<1d", "<1w", ">=1w", "out_of_order"),
  total_duration_ms: INT,
  total_ms: INT,
  user_witgen_ms: INT,
  viewport: enumOf("sm", "md", "lg"),
}

const FORWARDED_INT_MAX = 1e13

/**
 * Positive boundary for the PostHog export: each value must fit its key's declared domain.
 * Everything else — unknown keys, nested objects, out-of-enum strings, unbounded numbers — stays
 * in Postgres and never leaves.
 */
export function sanitizeForwardedProps(
  props: Record<string, unknown> | undefined,
): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {}
  for (const [key, value] of Object.entries(props ?? {})) {
    const spec = FORWARDED_PROPS[key]
    if (!spec) continue
    switch (spec.kind) {
      case "bool":
        if (typeof value === "boolean") out[key] = value
        break
      case "int":
        if (
          typeof value === "number" &&
          Number.isFinite(value) &&
          value >= 0 &&
          value < FORWARDED_INT_MAX
        ) {
          out[key] = Math.round(value)
        }
        break
      case "enum":
        if (typeof value === "string" && spec.values.has(value)) out[key] = value
        break
    }
  }
  return out
}

// Envelope grammars. The analytics id is a crypto.randomUUID() — anything else (including a 0x
// address, which is hex too) forwards as "anonymous". The app version forwards only when it is in
// the exact FORWARDED_APP_VERSIONS allowlist; platform is the closed client set.
const FORWARDED_DISTINCT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const FORWARDED_PLATFORMS: ReadonlySet<string> = new Set([
  "web",
  "paylink-web",
  "campaign-web",
  "ios",
  "android",
])

export function forwardedDistinctId(sessionId: string | undefined): string {
  return sessionId && FORWARDED_DISTINCT_ID.test(sessionId) ? sessionId : "anonymous"
}

/**
 * Exact allowlist of exported build identities (shared with the paylink forwarder): the values
 * our clients actually declare. Any other value — including the baked 40-hex commit SHA — drops:
 * shape rules can't tell a SHA from an unprefixed address, and even a truncated pass-through is a
 * chunked-exfiltration channel (five 8-hex events reassemble an address under one analytics id).
 * Build identity for deployed SHAs lives in Postgres only. Extend this set when a client ships a
 * new declared version.
 */
export const FORWARDED_APP_VERSIONS: ReadonlySet<string> = new Set(["dev", "1"])

export function forwardedAppVersion(appVersion: string | undefined): string | undefined {
  return appVersion && FORWARDED_APP_VERSIONS.has(appVersion) ? appVersion : undefined
}

export function forwardedEnvelope(
  platform: string | undefined,
  appVersion: string | undefined,
): Record<string, string> {
  const version = forwardedAppVersion(appVersion)
  return {
    ...(platform && FORWARDED_PLATFORMS.has(platform) ? { platform } : {}),
    ...(version ? { app_version: version } : {}),
  }
}

// IPv6 callers rotate freely inside their delegated prefix, so key them by prefix, not address.
// ponytail: /64 grouping; a /56-rotating attacker still gets 256 buckets — the global cap bounds that.
export function ipKey(ip: string): string {
  if (!ip.includes(":")) return ip
  const [head, tail = ""] = ip.split("::")
  const h = head ? head.split(":") : []
  const t = tail ? tail.split(":") : []
  return [...h, ...Array(8 - h.length - t.length).fill("0"), ...t].slice(0, 4).join(":")
}

// One onboarding session emits ~15 events; 120/min/IP is generous headroom.
const eventsLimiter = rateLimit({
  windowMs: 60_000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => ipKey(req.ip || "unknown"),
  message: { error: "Too many events" },
})

// Aggregate backstop: bounds total ingest even when per-IP buckets are rotated.
const globalLimiter = rateLimit({
  windowMs: 60_000,
  max: 3_000,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: () => "global",
  message: { error: "Ingest at capacity" },
})

export function createEventsRouter(pool: Pool, posthog?: PosthogForwarder): Router {
  const router = Router()

  // ponytail: single-event POST; add an array body if volume ever matters.
  router.post("/", globalLimiter, eventsLimiter, async (req, res) => {
    const parsed = EventSchema.safeParse(req.body)
    if (!parsed.success) {
      // Never log the body — issue paths only.
      console.warn(
        "[events] invalid body:",
        parsed.error.issues.map((i) => i.path.join(".")).join(","),
      )
      res.status(400).json({ error: "invalid event" })
      return
    }
    const { event, session_id, platform, app_version, props } = parsed.data
    // Browser/OS breakdowns come from the User-Agent request header, not the client body.
    const userAgent = req.headers["user-agent"]?.slice(0, 256) ?? null
    try {
      await pool.query(
        `INSERT INTO events (event, session_id, platform, app_version, user_agent, payload)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          event,
          session_id ?? null,
          platform ?? null,
          app_version ?? null,
          userAgent,
          JSON.stringify(props ?? {}),
        ],
      )
      // Dual-write AFTER the authoritative insert; capture() never throws, so the response and
      // the row can't be affected by a PostHog outage. Allowlisted events only, sanitized props.
      if (posthog && FORWARDED_EVENTS.has(event)) {
        posthog.capture({
          event,
          distinctId: forwardedDistinctId(session_id),
          properties: {
            ...sanitizeForwardedProps(props),
            ...forwardedEnvelope(platform, app_version),
          },
        })
      }
      res.status(204).end()
    } catch (err) {
      console.error("[events] insert failed:", err)
      res.status(500).json({ error: "internal error" })
    }
  })

  return router
}
