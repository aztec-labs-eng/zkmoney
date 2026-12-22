import { Router, type Request, type Response } from "express"
import { LANDING_ATTRIBUTION_VALUES, VIEWER_IP_HEADER } from "@obsidion/core/constants"
import {
  PASSKEY_CAMPAIGN_APP_VERSION,
  PASSKEY_CEREMONY_ENUM_PROPS as CEREMONY_ENUM_PROPS,
  PASSKEY_CEREMONY_EVENT,
  PASSKEY_CEREMONY_INTEGER_PROPS as CEREMONY_INTEGER_PROPS,
  PASSKEY_PROVIDERS,
  PASSKEY_TELEMETRY_PLATFORMS,
} from "@obsidion/core/passkeyTelemetry"
import rateLimit from "express-rate-limit"
import { z } from "zod"

import { APP_VERSION_PATTERN } from "../appVersion.js"
import type { Pool } from "../db/pool.js"
import type { PosthogEvent, PosthogForwarder } from "../posthog/forwarder.js"
import { browserFamily, deviceClass } from "../userAgentClass.js"

export const EventSchema = z.object({
  event: z.string().min(1).max(64),
  session_id: z.string().max(64).optional(),
  platform: z.string().max(32).optional(),
  app_version: z.string().max(64).optional(),
  props: z.record(z.string(), z.unknown()).optional(),
})

export const WALLET_USAGE_EVENTS: ReadonlySet<string> = new Set([
  "pxe_boot_completed",
  "pxe_boot_failed",
  "node_identity_unverified",
  "profile_rollup_skew",
  "tx_timing",
  "action_failed",
  "screening_blocked",
  "send_contact_selected",
  "send_amount_confirmed",
  "send_submitted",
  "paylink_create_opened",
  "paylink_create_amount_confirmed",
  "paylink_create_submitted",
  "paylink_visitor_chose",
  "paylink_ticket_paused",
  "request_created",
  "request_opened",
  "request_paid",
  "request_declined",
  "split_created",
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
  "savings_move_completed",
  "deposit_sheet_opened",
  "deposit_address_shown",
  "address_resolve_started",
  "deposit_resolve_stage",
  "address_resolve_succeeded",
  "address_resolve_failed",
  "address_published",
  "address_publish_failed",
  "address_publish_deferred",
  "deposit_funded",
  "deposit_swept",
  "deposit_self_swept",
  "deposit_recovered",
  "invest_opened",
  "invest_asset_opened",
  "deposit_coin_picked",
  "registration_terms_accepted",
  "passkey_by_tag_lookup_resolved",
  "passkey_ceremony",
  "backup_passkey_add",
  "backup_passkey_sign_in",
  "backup_rotation_unreadable",
  "backup_sheet_opened",
  "backup_add_tapped",
  "backup_add_checked",
  "backup_intro_answered",
  "backup_place_chosen",
  "backup_pay_submitted",
  "backup_rotation_phase",
  "backup_step_failed",
  "backup_cancelled",
  "backup_failure_answered",
  "backup_leave_prompted",
  "backup_block_action",
  "backup_delayed",
  "backup_recovery",
  "account_history_checked",
  "account_history_move_ended",
  "migration_prompted",
  "migration_started",
  "migration_stage",
  "migration_step_failed",
  "migration_resumed",
  "migration_completed",
  "wrapped_shown",
  "wrapped_opened",
  "wrapped_watched",
  "wrapped_shared",
  "wrapped_dismissed",
  "wrapped_failed",
])

export const STORED_ONLY_PROPS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["backup_passkey_add", new Set(["aaguid"])],
  ["backup_passkey_sign_in", new Set(["aaguid"])],
])

export const FORWARDED_EVENTS: ReadonlySet<string> = new Set([
  ...WALLET_USAGE_EVENTS,
  "marketing_landing_view",
  "marketing_cta_clicked",
  "marketing_film_opened",
  "marketing_section_viewed",
  "marketing_waitlist_joined",
  "marketing_tag_checked",
  "marketing_tag_suggestion_tapped",
  "marketing_tag_claim_clicked",
  "docs_page_viewed",
  "docs_page_depth",
  "docs_searched",
  "campaign_landing_view",
  "campaign_name_checked",
  "campaign_reserve_attempted",
  "campaign_reserve_started",
  "campaign_reserved",
  "campaign_reserve_failed",
  "campaign_queue_viewed",
  "campaign_granted_seen",
  "campaign_verified_seen",
  "campaign_tag_claimed_seen",
  "campaign_wallet_handoff",
  "campaign_tag_switch_clicked",
  "campaign_launch_app_clicked",
  "campaign_reminder_clicked",
  "campaign_in_app_shown",
  "campaign_in_app_exit",
  "campaign_phone_help_shown",
  "campaign_phone_help_exit",
  "campaign_phone_help_answer",
  "landing_viewed",
  "onboarding_started",
  "login_opened",
  "login_succeeded",
  "login_failed",
  "onboarding_create_attempted",
  "onboarding_tag_drawn",
  "onboarding_failed",
  "registration_deposit_opened",
  "name_sheet_opened",
  "past_user_check",
  "name_route_chosen",
  "onboarding_handle_checked",
  "onboarding_account_created",
  "onboarding_tag_claimed",
  "onboarding_tag_custody",
  "onboarding_oxide_stage",
  "golden_ticket_proof",
  "onboarding_completed",
  "wallet_entered",
  "registration_deposit_shown",
  "registration_deposit_funded",
  "registration_deposit_swept",
  "registration_lapsed",
  "tag_change_opened",
  "tag_change_route_chosen",
  "tag_change_confirmed",
  "tag_change_funded",
  "tag_change_registered",
  "tag_change_abandoned",
  "handoff_received",
  "handoff_adopted",
  "onboarding_in_app_shown",
  "onboarding_in_app_exit",
  "onboarding_phone_handoff_shown",
  "onboarding_phone_handoff_exit",
  "wallet_opened",
])

const DOCS_PAGES = [
  "index",
  "faq",
  "get-started",
  "passkeys",
  "deposit",
  "send-and-receive",
  "withdraw",
  "savings",
  "investments",
  "limits",
  "fees",
  "address-screening",
  "trust",
  "privacy",
  "exit",
  "upgrades",
  "glossary",
  "desktop-app",
  "desktop",
  "how-it-works",
  "run-an-enclave",
  "run-a-relayer",
  "cli",
  "privacy-policy",
  "terms",
  "search",
  "not_found",
]

const DOCS_SEARCH_EVENT = "docs_searched"

type ForwardedPropSpec =
  | { kind: "bool" }
  | { kind: "int" }
  | { kind: "enum"; values: ReadonlySet<string> }

const enumOf = (...values: string[]): ForwardedPropSpec => ({
  kind: "enum",
  values: new Set(values),
})
const BOOL: ForwardedPropSpec = { kind: "bool" }
const INT: ForwardedPropSpec = { kind: "int" }

export const FORWARDED_PROPS: Readonly<Record<string, ForwardedPropSpec>> = {
  account: enumOf("new", "existing"),
  action: enumOf(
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
    "draw_tag",
    "enter",
    "enter:by-tag",
    "enter_passkey",
    "identity:unlock",
    "identity:choose-passkey",
    "paylink:cancel",
    "paylink:claim",
    "paylink:claim-l1",
    "paylink:create",
    "paylink:reclaim",
    "paylink:signin",
    "paylink_settle",
    "pending_retry",
    "registration_deposit",
    "request-link:remove",
    "reregister_check",
    "savings:move",
    "unlock_access",
    "use_existing_backup",
    "invest:withdraw",
    "upgrade:open",
    "withdraw:old-version-self-refund",
    "withdraw:bridge-out",
    "withdraw:submit",
    "withdrawal:self-finalize",
    "withdrawal:swap-execute",
    "withdrawal:swap-recover",
    "shown",
    "upgrade",
    "withdraw",
    "closed",
    "continue",
    "back",
    "deposit",
    "activity",
    "savings",
    "migration",
    "sign_out",
  ),
  address_source: enumOf("pool", "filling", "derived"),
  amount_bucket: enumOf("<5", "<10", "<50", "<100", "<500", "<1k", ">=1k", "any"),
  answer: enumOf("stay", "confirm"),
  approvals: enumOf("1", "2-3", "4+"),
  asset: enumOf("main", "eth"),
  attempt: enumOf("1", "2+"),
  attempts: INT,
  attention: enumOf("stranded", "route", "corrupt", "move"),
  batches: INT,
  block: enumOf(
    "first_passkey",
    "registered",
    "route",
    "savings",
    "withdrawal",
    "link",
    "upgrade",
    "migration",
    "balance",
    "pieces",
    "synced",
    "uses",
  ),
  blocks: enumOf("1", "2", "3+"),
  cached: BOOL,
  call: enumOf("eth_chainId", "ROLLUP_VERSION", "ROLLUP", "INBOX"),
  campaign: enumOf("waitlist", "mobile-app", "card", "beta", "investments", "other"),
  charged: enumOf("nothing", "funding"),
  cta: enumOf(
    "nav_wallet",
    "hero_wallet",
    "tag_card_wallet",
    "closing_wallet",
    "closing_docs",
    "footer_wallet",
    "footer_desktop",
    "faq_desktop",
    "faq_limits",
    "passkeys_docs",
    "welcome_back_verify",
    "how_docs",
    "how_trust",
    "footer_get_started",
    "footer_docs",
    "footer_privacy",
    "footer_trust",
    "footer_privacy_policy",
    "footer_terms",
    "github",
    "menu_waitlist",
    "strip_waitlist",
    "hero_card",
    "privacy_ethbeat",
    "oxide_docs",
    "oxide_github",
    "start_past_tag",
    "start_fees",
    "closing_waitlist",
    "footer_waitlist",
    "footer_x",
    "nav_sign_in",
    "menu_wallet",
    "menu_sign_in",
    "overview_wallet",
    "savings_wallet",
    "invest_wallet",
    "start_random_wallet",
    "start_tag_wallet",
    "waitlist_home",
    "waitlist_wallet",
    "waitlist_general",
    "waitlist_mobile_app",
    "waitlist_card",
    "waitlist_beta",
    "waitlist_privacy_policy",
    "waitlist_terms",
  ),
  close_answer: enumOf("no_phone", "no_bluetooth", "windows_hello", "phone_failed", "other"),
  code: enumOf(
    "tag_taken",
    "tag_mismatch",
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
    "passkey_wrong_device",
    "passkey_device_bound",
    "passkey_no_wallet",
    "passkey_unsupported_provider",
    "passkey_phone_unreachable",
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
    "backup_envelope_failed",
    "passkey_unverified",
    "unknown",
    "taken",
    "blocked",
    "passkey_cancelled",
    "passkey_wrong_device",
    "passkey_device_bound",
    "passkey_no_wallet",
    "passkey_unsupported_provider",
    "passkey_phone_unreachable",
    "passkey_refused",
    "preflight_cancelled",
    "completion_failed",
    "retry",
    "mismatch",
    "profile-skew",
    "l1-unavailable",
    "l1-rpc-no-simulate",
    "unreachable",
    "corrupt",
    "other",
    "wrong_account",
    "reverted",
    "recipient",
    "stale_plan",
    "check_failed",
    "tx.interrupted",
    "tx.failed",
    "sponsorship.paused",
    "sponsorship.feesTooHigh",
    "sponsorship.allowanceExhausted",
    "wallet.notReady",
    "timeout",
    "invariant",
  ),
  coin: enumOf("dai", "usdc", "usdt", "eth", "weth", "other"),
  choice: enumOf(
    "account",
    "ethereum",
    "phone",
    "phone-or-key",
    "key",
    "1password",
    "proton",
    "computer",
    "none",
    "existing",
  ),
  control: enumOf(
    "open_link",
    "copy_link",
    "update_link",
    "try_anyway",
    "try_again",
    "phone_link",
    "security_key",
    "retry",
    "phone",
    "back",
    "cancel",
    "keys",
    "check",
    "report",
    "close",
  ),
  cross_origin_isolated: BOOL,
  custody_to_confirmed_ms: INT,
  default: enumOf("phone", "phone-or-key", "key", "1password", "proton", "computer"),
  delay: enumOf("route", "uses", "late"),
  device_bound: BOOL,
  duration_ms: INT,
  deposit_intent: BOOL,
  depth: enumOf("25", "50", "75", "100"),
  direction: enumOf("in", "out"),
  doc: enumOf(...DOCS_PAGES),
  enclave_ms: INT,
  entry: enumOf("ready", "blocked", "low_balance", "unavailable", "first_passkey", "unreadable"),
  eta: enumOf("<5m", "<15m", "<30m", ">=30m"),
  extra: BOOL,
  faster: enumOf("offered", "blocked", "none"),
  fee_waived: BOOL,
  flavor: enumOf("direct", "email", "zk"),
  found: BOOL,
  flow: enumOf(
    "send",
    "request",
    "withdraw",
    "deposit",
    "deposit-exit",
    "paylink-create",
    "paylink-claim",
    "paylink-claim-l1",
    "paylink-reclaim",
    "paylink-refund",
    "request-link",
    "migration",
    "migration-arrival",
    "past-user",
  ),
  fresh: BOOL,
  from: enumOf(
    "home_card",
    "settings_card",
    "settings_row",
    "activity",
    "cancel",
    "failure_sheet",
    "check_passkeys",
  ),
  from_doc: enumOf(...DOCS_PAGES),
  from_search: BOOL,
  gap_ms: INT,
  fulfills_request: BOOL,
  funding: enumOf("wallet", "external"),
  hardware_concurrency: INT,
  holdings: enumOf("main", "savings", "both"),
  in_app: enumOf("ios_x", "ios_other", "android_x", "android_other"),
  in_flight: BOOL,
  interest_app: BOOL,
  interest_beta: BOOL,
  interest_card: BOOL,
  kernel_witgen_ms: INT,
  kind: enumOf(
    "standard",
    "earned_tag",
    "withdraw",
    "savings",
    "paylink",
    "user",
    "plan",
    "chain",
    "fee",
    "network",
    "check",
    "error",
    "declined",
    "refused",
    "credential-too-long",
    "changed",
    "first-passkey",
    "route-not-live",
    "route",
    "corrupt",
    "funding-open",
    "not-cancellable",
    "deposit-read",
    "unknown",
    "leave",
    "cancel",
  ),
  leftover: BOOL,
  legs: INT,
  l1_version: INT,
  l1_wait_ms: INT,
  position: enumOf("1", "2", "3"),
  links: enumOf("0", "1", "2+"),
  list: enumOf("general", "app", "card", "beta"),
  method: enumOf("picker", "existing", "fresh", "etherfi"),
  mode: enumOf("create", "enter"),
  more_keys: BOOL,
  named: BOOL,
  network: enumOf("ethereum", "other"),
  notes_used: INT,
  offer: enumOf("left", "claimed", "unavailable", "loading"),
  options: INT,
  os: enumOf("ios", "macos", "android", "windows", "linux", "chromeos", "unknown"),
  outcome: enumOf(
    "granted",
    "queued",
    "unknown",
    "unreachable",
    "succeeded",
    "cancelled",
    "refused",
    "failed",
    "none",
    "pending",
    "never-sent",
    "mined",
    "swept",
    "reverted",
    "dead",
    "moved",
    "partial",
    "declined",
    "stuck",
  ),
  page: enumOf("landing", "invite", "welcome_back", "waitlist", "mobile_app", "card", "beta"),
  plain_reason: enumOf(
    "sign_in",
    "no_material",
    "seal_pending",
    "seal_failed",
    "no_shared_domain",
    "error",
  ),
  phase: enumOf(
    "awaiting_deposit",
    "funded",
    "none",
    "created",
    "signed",
    "published",
    "swept",
    "rerooted",
    "moved",
    "done",
    "installed",
    "conflict",
    "recovered",
    "attention",
    "unknown",
  ),
  picker: BOOL,
  pooled: BOOL,
  prev_phase_ms: INT,
  prev_stage_ms: INT,
  prf_at_create: BOOL,
  provider: { kind: "enum", values: new Set(PASSKEY_PROVIDERS) },
  route: enumOf("ethereum", "enter", "unlock"),
  profile_version: INT,
  proving_ms: INT,
  reason: enumOf(
    "registration",
    "stuck",
    "unswappable",
    "unsweepable",
    "registration-quote",
    "stranded",
    "provider",
    "no-prf",
    "key-no-prf",
    "unverified",
    "other-credential",
    "same-manager",
    "sign-up",
    "other-account",
  ),
  registration: BOOL,
  result: enumOf("empty", "found", "unclaimed", "incomplete"),
  screen: enumOf(
    "tag_reserved",
    "granted",
    "verified",
    "tag_claimed",
    "landing",
    "name_sheet",
    "keys",
    "blocked",
    "low_balance",
    "unavailable",
    "first_passkey",
    "approve",
    "adding",
    "finish",
    "done",
    "recovery",
    "failed",
    "unreadable",
  ),
  referrer: enumOf(
    "google",
    "bing",
    "duckduckgo",
    "brave",
    "yahoo",
    "x",
    "reddit",
    "telegram",
    "discord",
    "youtube",
    "linkedin",
    "facebook",
    "instagram",
    "github",
    "hacker-news",
    "farcaster",
    "aztec",
    "other",
  ),
  section: enumOf(
    "overview",
    "private",
    "tags",
    "paylinks",
    "receive",
    "savings",
    "invest",
    "passkeys",
    "oxide",
    "start",
    "faq",
    "closing",
    "footer",
    "demo",
    "how",
  ),
  sessions: INT,
  shares: enumOf("1", "2", "3", "4", "5+"),
  sheet: enumOf("closed", "refused", "changed", "failed", "fees", "damaged", "mismatch"),
  sheet_open: enumOf("under_10s", "10s_plus"),
  sheet_route: enumOf("phone_qr", "security_key"),
  simulation_ms: INT,
  since_confirm_ms: INT,
  since_start_ms: INT,
  source: enumOf(
    "contact",
    "link",
    "pay_page",
    "direct",
    "email",
    "x-post",
    "x-ads",
    "invite",
    "search",
    "telegram",
    "discord",
    "reddit",
    "wallet",
    "other",
    "v6",
    "v6-sky",
    "v6+v6-sky",
  ),
  speed: enumOf("standard", "faster"),
  split: BOOL,
  surface: enumOf("gate", "enter", "onboarding"),
  stage: enumOf(
    "building",
    "proving",
    "submitting",
    "resolving",
    "signing-in",
    "proving-jwt",
    "broadcasting",
    "connecting",
    "minting",
    "sending",
    "awaiting-browser",
    "confirming",
    "done",
    "derive",
    "claim",
    "broadcast",
    "created",
    "link_opened",
    "claimed",
    "refunded",
    "preparing",
    "awaiting_messages",
    "subscribing",
    "recovering",
    "arriving",
    "waiting",
    "check",
  ),
  state: enumOf("held", "sent", "recovered", "empty"),
  status: enumOf("ok", "incomplete", "failed", "available", "taken", "blocked"),
  step: enumOf(
    "check",
    "preparing",
    "broadcasting",
    "awaiting_messages",
    "subscribing",
    "recovering",
    "arriving",
    "waiting",
    "add",
    "approve",
    "fund",
    "move",
    "cancel",
    "recover",
    "finish",
  ),
  sync_ms: INT,
  tag_result: enumOf("available", "taken", "invalid", "unknown"),
  ticket: BOOL,
  time_to_claim: enumOf("<1h", "<1d", "<1w", ">=1w", "out_of_order"),
  total_duration_ms: INT,
  total_ms: INT,
  transport: enumOf("sealed", "plain"),
  trigger: enumOf("click", "auto"),
  unswept: BOOL,
  user_witgen_ms: INT,
  vault: enumOf("sky", "steakhouse-usdc"),
  via: enumOf("in_app_card", "try_anyway", "phone_link"),
  viewport: enumOf("sm", "md", "lg"),
  when: enumOf("up_front", "after_override", "after_miss"),
  windows10_warning: BOOL,
  windows_release: enumOf("10", "11"),
}

const FORWARDED_INT_MAX = 1e13

export function sanitizeForwardedProps(
  props: Record<string, unknown> | undefined,
  specs: Readonly<Record<string, ForwardedPropSpec>> = FORWARDED_PROPS,
): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {}
  for (const [key, value] of Object.entries(props ?? {})) {
    const spec = specs[key]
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

export const FORWARDED_DISTINCT_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
export const APP_PLATFORMS: ReadonlySet<string> = new Set(["ios", "android"])

const FORWARDED_PLATFORMS: ReadonlySet<string> = new Set([
  "web",
  "web-signup",
  "marketing-web",
  "docs-web",
  "campaign-web",
  ...APP_PLATFORMS,
])

export function forwardedDistinctId(sessionId: string | undefined): string {
  return sessionId && FORWARDED_DISTINCT_ID.test(sessionId) ? sessionId : "anonymous"
}

export const FORWARDED_APP_VERSION =
  /^(?:dev|1|(\d{1,4}\.\d{1,4}\.\d{1,4}(?:-(?:alpha|beta|rc)\.\d{1,4})?)(?:\+\d{1,16})?)$/

export function forwardedAppVersion(appVersion: string | undefined): string | undefined {
  const match = appVersion?.match(FORWARDED_APP_VERSION)
  return match ? match[1] ?? match[0] : undefined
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

export const VIEWER_GEO_HEADER = "x-viewer-geo"

export const VIEWER_GEO_PROPS: readonly string[] = ["geo_country", "geo_region"]

const VIEWER_GEO = /^([A-Z]{2})(?:-[A-Z0-9]{1,3})?$/

export function viewerGeo(header: string | undefined): Record<string, string> {
  const match = header?.match(VIEWER_GEO)
  if (!match) return {}
  return match[0] === match[1]
    ? { geo_country: match[1] }
    : { geo_country: match[1], geo_region: match[0] }
}

export function isConsentedWalletEvent(row: {
  event: string
  session_id: string | null
  platform: string | null
  app_version: string | null
}): boolean {
  return (
    WALLET_USAGE_EVENTS.has(row.event) &&
    row.platform !== null &&
    (row.platform === "web" || APP_PLATFORMS.has(row.platform)) &&
    row.session_id !== null &&
    FORWARDED_DISTINCT_ID.test(row.session_id) &&
    row.app_version !== null &&
    APP_VERSION_PATTERN.test(row.app_version)
  )
}

export const VIEWER_USER_AGENT_HEADER = "x-viewer-user-agent"

export const MARKETING_DEVICE_PROPS: readonly string[] = ["device_class", "browser_family"]

export function marketingDevice(
  platform: string | undefined,
  userAgent: string | undefined,
): Record<string, string> {
  if (platform !== "marketing-web") return {}
  return { device_class: deviceClass(userAgent), browser_family: browserFamily(userAgent) }
}

function withoutViewerGeo(props: Record<string, unknown>): Record<string, unknown> {
  const kept = { ...props }
  for (const key of [...VIEWER_GEO_PROPS, ...MARKETING_DEVICE_PROPS]) delete kept[key]
  return kept
}

export const PASSKEY_CEREMONY_ENUM_PROPS: ReadonlyMap<string, ReadonlySet<string>> = new Map(
  Object.entries(CEREMONY_ENUM_PROPS).map(
    ([key, values]) => [key, new Set<string>(values)] as const,
  ),
)

export const PASSKEY_CEREMONY_INTEGER_PROPS: ReadonlyMap<string, readonly [number, number]> =
  new Map(Object.entries(CEREMONY_INTEGER_PROPS))

const PASSKEY_PLATFORMS: ReadonlySet<string> = new Set(PASSKEY_TELEMETRY_PLATFORMS)
export const PASSKEY_SIGNUP_PLATFORM = "web-signup"

const PasskeyCeremonySchema = EventSchema.extend({
  event: z.literal(PASSKEY_CEREMONY_EVENT),
  session_id: z.unknown().optional(),
  platform: z.unknown().optional(),
  app_version: z.unknown().optional(),
})

interface StoredEvent {
  event: string
  session_id: string | null
  platform: string | null
  app_version: string | null
  user_agent: string | null
  payload: Record<string, unknown>
  hour_of?: string | null
}

export function projectPasskeyProps(
  props: Record<string, unknown> | undefined,
  platform: string | null,
): Record<string, string | number> {
  const payload: Record<string, string | number> = {}
  for (const [key, value] of Object.entries(props ?? {})) {
    if (key === "flow" && platform !== "web") continue
    if (typeof value === "string" && PASSKEY_CEREMONY_ENUM_PROPS.get(key)?.has(value)) {
      payload[key] = value
    } else if (typeof value === "number" && Number.isInteger(value)) {
      const range = PASSKEY_CEREMONY_INTEGER_PROPS.get(key)
      if (range && value >= range[0] && value <= range[1]) payload[key] = value
    }
  }
  return payload
}

export function projectPasskeyEnvelope(
  platform: unknown,
  appVersion: unknown,
): { platform: string | null; app_version: string | null } {
  const kept = typeof platform === "string" && PASSKEY_PLATFORMS.has(platform) ? platform : null
  const version = typeof appVersion === "string" ? appVersion : null
  const keepVersion =
    ((kept === "web" || kept === PASSKEY_SIGNUP_PLATFORM) &&
      version !== null &&
      APP_VERSION_PATTERN.test(version)) ||
    (kept === "campaign-web" && version === PASSKEY_CAMPAIGN_APP_VERSION)
  return { platform: kept, app_version: keepVersion ? version : null }
}

export function projectPasskeyCeremony(body: z.infer<typeof PasskeyCeremonySchema>): StoredEvent {
  const { platform, app_version } = projectPasskeyEnvelope(body.platform, body.app_version)
  const sessionId =
    platform === "web" &&
    typeof body.session_id === "string" &&
    FORWARDED_DISTINCT_ID.test(body.session_id)
      ? body.session_id
      : null
  return {
    event: PASSKEY_CEREMONY_EVENT,
    session_id: sessionId,
    platform,
    app_version,
    user_agent: null,
    payload: projectPasskeyProps(body.props, platform),
  }
}

const ENTRY = enumOf("direct", "link", "invite", "ticket")

const ATTRIBUTION = {
  utm_medium: enumOf(...LANDING_ATTRIBUTION_VALUES.utm_medium),
  utm_campaign: enumOf(...LANDING_ATTRIBUTION_VALUES.utm_campaign),
  utm_content: enumOf(...LANDING_ATTRIBUTION_VALUES.utm_content),
  referring_domain: enumOf(...LANDING_ATTRIBUTION_VALUES.referring_domain),
  channel: enumOf(
    "paylink",
    "ticket",
    "request_link",
    "split_link",
    "pay_page",
    "invite",
    "site",
    "welcome_back",
    "none",
  ),
  source: enumOf(
    "email",
    "x-post",
    "x-ads",
    "invite",
    "search",
    "telegram",
    "discord",
    "reddit",
    "other",
    "direct",
  ),
}
const LOGIN_METHOD = enumOf("chooser", "pinned")

export const ONBOARDING_EVENT_PROPS: ReadonlyMap<
  string,
  Readonly<Record<string, ForwardedPropSpec>>
> = new Map(
  Object.entries<Record<string, ForwardedPropSpec>>({
    landing_viewed: {
      page: enumOf("signup", "login", "paylink", "request_link", "split_link", "pay_page"),
      ...ATTRIBUTION,
    },
    onboarding_started: { entry: ENTRY, ...ATTRIBUTION },
    login_opened: { ...ATTRIBUTION },
    login_succeeded: { method: LOGIN_METHOD, ...ATTRIBUTION },
    login_failed: { method: LOGIN_METHOD, code: FORWARDED_PROPS.code, ...ATTRIBUTION },
    onboarding_create_attempted: { attempt: enumOf("1", "2+"), entry: ENTRY, ...ATTRIBUTION },
    onboarding_tag_drawn: { shuffle: BOOL },
    past_user_check: {
      outcome: enumOf(
        "passed",
        "linked",
        "claimed",
        "none",
        "not_found",
        "blocked",
        "unsigned",
        "failed",
      ),
      link: BOOL,
      ...ATTRIBUTION,
    },
    onboarding_account_created: {
      mode: enumOf("create", "enter"),
      duration_ms: INT,
      route: enumOf("random", "paid", "past_user", "ticket"),
      ...ATTRIBUTION,
    },
    onboarding_oxide_stage: { stage: enumOf("derive", "claim", "broadcast"), prev_stage_ms: INT },
    golden_ticket_proof: {
      status: enumOf("ok", "failed"),
      wasm_ms: INT,
      witness_ms: INT,
      backend_ms: INT,
      prove_ms: INT,
      total_ms: INT,
    },
    onboarding_failed: {
      step: enumOf("draw", "account", "claim"),
      code: FORWARDED_PROPS.code,
      ...ATTRIBUTION,
    },
    wallet_entered: { entry: ENTRY, ...ATTRIBUTION },
    registration_deposit_opened: {},
    name_sheet_opened: { screen: enumOf("deposit", "settings", "activation") },
    onboarding_handle_checked: { status: enumOf("available", "taken", "blocked") },
    name_route_chosen: { route: enumOf("pay", "invite", "past_user") },
    registration_deposit_shown: {
      route: enumOf("random", "paid", "invite", "past_user", "ticket"),
    },
    registration_deposit_funded: { duration_ms: INT },
    registration_deposit_swept: { duration_ms: INT },
    onboarding_tag_custody: { duration_ms: INT },
    onboarding_tag_claimed: { custody_to_confirmed_ms: INT, duration_ms: INT },
    onboarding_completed: { total_duration_ms: INT, named: BOOL, resumed: BOOL, ...ATTRIBUTION },
    registration_lapsed: { phase: enumOf("awaiting_deposit", "funded", "none") },
    tag_change_opened: {},
    tag_change_route_chosen: { route: enumOf("pay", "invite", "past_user") },
    tag_change_confirmed: {
      amount_bucket: enumOf("<5", "<10", "<50", "<100", "<500", "<1k", ">=1k"),
      speed: enumOf("standard", "faster"),
    },
    tag_change_funded: { duration_ms: INT },
    tag_change_registered: { duration_ms: INT },
    tag_change_abandoned: {
      step: enumOf("sheet", "confirm", "account", "funding"),
      reason: enumOf(
        "cancelled",
        "balance_short",
        "records_pending",
        "savings_held",
        "allowance_short",
        "passkey_refused",
        "failed",
      ),
    },
    handoff_received: {
      receipt: enumOf("accepted", "rejected", "plain"),
      rejection: enumOf(
        "not_from_campaign",
        "malformed",
        "no_key",
        "no_shared_domain",
        "unreadable",
        "invalid",
        "error",
      ),
    },
    handoff_adopted: {
      key_source: enumOf("handoff", "cache", "ceremony"),
      material: enumOf("accepted", "none"),
    },
    onboarding_in_app_shown: {
      when: enumOf("up_front", "after_miss"),
      in_app: FORWARDED_PROPS.in_app,
      screen: enumOf("enter", "onboarding"),
    },
    onboarding_in_app_exit: {
      when: enumOf("up_front", "after_miss"),
      in_app: FORWARDED_PROPS.in_app,
      screen: enumOf("enter", "onboarding"),
      control: enumOf("open_link", "copy_link", "update_link"),
    },
    onboarding_phone_handoff_shown: { os: FORWARDED_PROPS.os },
    onboarding_phone_handoff_exit: {
      os: FORWARDED_PROPS.os,
      control: enumOf("copy_link", "back"),
    },
    wallet_opened: {},
  }),
)

export const ONBOARDING_PLATFORMS: ReadonlySet<string> = new Set([
  PASSKEY_SIGNUP_PLATFORM,
  ...APP_PLATFORMS,
])

const OnboardingEventSchema = EventSchema.extend({
  session_id: z.unknown().optional(),
  platform: z.unknown().optional(),
  app_version: z.unknown().optional(),
})

export function projectOnboardingProps(
  event: string,
  props: Record<string, unknown> | undefined,
): Record<string, string | number | boolean> {
  return sanitizeForwardedProps(props, ONBOARDING_EVENT_PROPS.get(event) ?? {})
}

export function projectOnboardingEvent(body: z.infer<typeof OnboardingEventSchema>): StoredEvent {
  const platform =
    typeof body.platform === "string" && ONBOARDING_PLATFORMS.has(body.platform)
      ? body.platform
      : null
  const version =
    platform !== null &&
    typeof body.app_version === "string" &&
    APP_VERSION_PATTERN.test(body.app_version)
      ? body.app_version
      : null
  return {
    event: body.event,
    session_id: null,
    platform,
    app_version: version,
    user_agent: null,
    payload: projectOnboardingProps(body.event, body.props),
  }
}

export function utcHour(date: Date): string {
  const hour = new Date(date)
  hour.setUTCMinutes(0, 0, 0)
  return hour.toISOString()
}

export const STORED_HOUR_SQL = (param: number) =>
  `date_trunc('hour', COALESCE($${param}::timestamptz, now()) AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`

function insertEvent(pool: Pool, row: StoredEvent) {
  const values = [
    row.event,
    row.session_id,
    row.platform,
    row.app_version,
    row.user_agent,
    JSON.stringify(row.payload),
  ]
  return row.hour_of !== undefined
    ? pool.query(
        `INSERT INTO events (event, session_id, platform, app_version, user_agent, payload, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, ${STORED_HOUR_SQL(7)})`,
        [...values, row.hour_of],
      )
    : pool.query(
        `INSERT INTO events (event, session_id, platform, app_version, user_agent, payload)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        values,
      )
}

function rejectInvalid(res: Response, error: z.ZodError): void {
  console.warn("[events] invalid body:", error.issues.map((i) => i.path.join(".")).join(","))
  res.status(400).json({ error: "invalid event" })
}

export function ipKey(ip: string): string {
  if (!ip.includes(":")) return ip
  const [head, tail = ""] = ip.split("::")
  const h = head ? head.split(":") : []
  const t = tail ? tail.split(":") : []
  return [...h, ...Array(8 - h.length - t.length).fill("0"), ...t].slice(0, 4).join(":")
}

export function viewerKey(req: Request): string {
  return ipKey(req.header(VIEWER_IP_HEADER)?.trim() || req.ip || "unknown")
}

const eventsLimiter = rateLimit({
  windowMs: 60_000,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: viewerKey,
  message: { error: "Too many events" },
})

const globalLimiter = rateLimit({
  windowMs: 60_000,
  max: 10_000,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: () => "global",
  message: { error: "Ingest at capacity" },
})

export function createEventsRouter(
  pool: Pool,
  posthog?: PosthogForwarder,
  now?: () => Date,
): Router {
  const router = Router()

  router.post("/", globalLimiter, eventsLimiter, async (req, res) => {
    const receivedAt = (now?.() ?? new Date()).toISOString()
    let row: StoredEvent
    let capture: PosthogEvent | undefined
    if (req.body?.event === PASSKEY_CEREMONY_EVENT) {
      const parsed = PasskeyCeremonySchema.safeParse(req.body)
      if (!parsed.success) return rejectInvalid(res, parsed.error)
      row = projectPasskeyCeremony(parsed.data)
      if (row.platform === "web") {
        capture = {
          event: row.event,
          distinctId: forwardedDistinctId(row.session_id ?? undefined),
          properties: {
            ...row.payload,
            ...forwardedEnvelope(row.platform, row.app_version ?? undefined),
          },
        }
      } else {
        row.hour_of = now?.().toISOString() ?? null
      }
    } else if (ONBOARDING_EVENT_PROPS.has(req.body?.event)) {
      const parsed = OnboardingEventSchema.safeParse(req.body)
      if (!parsed.success) return rejectInvalid(res, parsed.error)
      row = projectOnboardingEvent(parsed.data)
      row.hour_of = now?.().toISOString() ?? null
    } else {
      const parsed = EventSchema.safeParse(req.body)
      if (!parsed.success) return rejectInvalid(res, parsed.error)
      const { event, session_id, platform, app_version, props } = parsed.data
      row = {
        event,
        session_id: session_id ?? null,
        platform: platform ?? null,
        app_version: app_version ?? null,
        user_agent:
          event === DOCS_SEARCH_EVENT ? null : req.headers["user-agent"]?.slice(0, 256) ?? null,
        payload: withoutViewerGeo(props ?? {}),
      }
      capture = {
        event,
        distinctId: forwardedDistinctId(session_id),
        properties: {
          ...sanitizeForwardedProps(props),
          ...forwardedEnvelope(platform, app_version),
          ...marketingDevice(
            platform,
            req.get(VIEWER_USER_AGENT_HEADER) ?? req.headers["user-agent"],
          ),
        },
      }
    }
    const geo = isConsentedWalletEvent(row) ? viewerGeo(req.get(VIEWER_GEO_HEADER)) : {}
    row.payload = { ...row.payload, ...geo }
    if (capture) capture.properties = { ...capture.properties, ...geo }
    try {
      await insertEvent(pool, row)
      if (posthog && capture && FORWARDED_EVENTS.has(row.event))
        posthog.capture({ ...capture, timestamp: receivedAt })
      res.status(204).end()
    } catch (err) {
      console.error("[events] insert failed:", err)
      res.status(500).json({ error: "internal error" })
    }
  })

  return router
}
