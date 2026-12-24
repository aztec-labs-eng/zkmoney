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
 * The events the wallet sends through its consent-gated `fireEvent` channel: the `AnalyticsEvent`
 * union in packages/web-wallet/src/lib/analytics.ts, which the wallet's export contract test holds
 * to this set. A new wallet event must be added here to forward.
 */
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
  // A move into or out of Savings that landed: its direction and vault, never an amount.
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
  // Investments: the screen, an investing asset's page, and the coin picked in Add money.
  "invest_opened",
  "invest_asset_opened",
  "deposit_coin_picked",
  // Registration terms (ULT-777).
  "registration_terms_accepted",
  // Find my passkey by tag: the L1 read found the tag's credential.
  "passkey_by_tag_lookup_resolved",
  // Passkey results; stored and forwarded only through the passkey projection, never
  // FORWARDED_PROPS. Campaign and signup results share the name and reach PostHog through
  // posthog/passkeyForward.ts.
  "passkey_ceremony",
  // One per backup passkey add attempt and per backup passkey sign-in. Their `aaguid` is
  // STORED_ONLY_PROPS: kept in Postgres, never sent to PostHog.
  "backup_passkey_add",
  "backup_passkey_sign_in",
  // A saved backup rotation the wallet cannot read: only what it tells of funds.
  "backup_rotation_unreadable",
  // The backup passkey funnel: the sheet, the add and its payment, the rotation's
  // phases, failures and exits, and the funds found at the account's earlier address.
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
  // The v5 to v6 upgrade funnel (wallet-features/src/flows/migration/useMigrationFunnel.ts).
  "migration_prompted",
  "migration_started",
  "migration_stage",
  "migration_step_failed",
  "migration_resumed",
  "migration_completed",
  // The 2026 Wrapped pill and video (web-wallet/src/ui/wrapped). The post's URL is never sent.
  "wrapped_shown",
  "wrapped_opened",
  "wrapped_watched",
  "wrapped_shared",
  "wrapped_dismissed",
  "wrapped_failed",
])

/**
 * Props a wallet event sends that stay in Postgres and are never forwarded: they have no
 * FORWARDED_PROPS rule, and the wallet's export contract test exempts exactly these pairs.
 */
export const STORED_ONLY_PROPS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["backup_passkey_add", new Set(["aaguid"])],
  ["backup_passkey_sign_in", new Set(["aaguid"])],
])

/**
 * Outbound allowlist. Ingest stays lenient (unknown events land in Postgres, which we control and
 * can purge), but the PostHog copy is a third-party export: only known events leave, and only with
 * properties fitting the per-key schema below — an address, tag, fragment, or free-text blob
 * POSTed by a buggy or hostile client never reaches PostHog.
 */
export const FORWARDED_EVENTS: ReadonlySet<string> = new Set([
  ...WALLET_USAGE_EVENTS,
  // marketing-web's identifier-free page pings.
  "marketing_landing_view",
  "marketing_cta_clicked",
  "marketing_film_opened",
  "marketing_section_viewed",
  "marketing_waitlist_joined",
  "marketing_tag_checked",
  "marketing_tag_suggestion_tapped",
  "marketing_tag_claim_clicked",
  // The docs site's identifier-free reading pings.
  "docs_page_viewed",
  "docs_page_depth",
  "docs_searched",
  // launch-campaign-web's identifier-free waitlist funnel (ULT-774).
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
  // "Pick a different tag": an intentional restart, not a departure.
  "campaign_tag_switch_clicked",
  // Sent only by campaign builds from before campaign_wallet_handoff.
  "campaign_launch_app_clicked",
  // Reminder email clicks (ULT-1048).
  "campaign_reminder_clicked",
  // The "open this in your browser" card in an app's built-in browser: shown, and a control tapped.
  "campaign_in_app_shown",
  "campaign_in_app_exit",
  // The help card after a laptop's passkey sheet closed with nothing saved: shown, a control
  // tapped, and the answer to "What happened?".
  "campaign_phone_help_shown",
  "campaign_phone_help_exit",
  "campaign_phone_help_answer",
  // The onboarding stream and the hand-off diagnostics: stored and forwarded only through
  // ONBOARDING_EVENT_PROPS and the hourly job, never FORWARDED_PROPS.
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
  // Sent by no current build; listed so the hourly scan keeps matching its index (015).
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
  // The wallet's "open this in your browser" card: its first display per page load per moment, and
  // each control tapped.
  "onboarding_in_app_shown",
  "onboarding_in_app_exit",
  // The sign-up sheet's hand-off to the phone where the computer can't reach one: its QR code
  // shown, and a control tapped.
  "onboarding_phone_handoff_shown",
  "onboarding_phone_handoff_exit",
  // The all-user daily count: at most one per browser per UTC day, from a wallet holding an account.
  "wallet_opened",
])

/**
 * The docs site's pages by doc id (packages/docs src/docs.ts), its search page, and any path it
 * does not serve. packages/docs test/metrics.test.ts mirrors the list.
 */
const DOCS_PAGES = [
  "index",
  "faq",
  "get-started",
  "passkeys",
  "passkey-troubleshooting",
  "deposit",
  "send-and-receive",
  "withdraw",
  "savings",
  "investments",
  "limits",
  "fees",
  "address-screening",
  "trust",
  "trust-overview",
  "privacy",
  "privacy-hygiene",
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

/** A docs search holds typed words, so its row is stored without the browser's user agent. */
const DOCS_SEARCH_EVENT = "docs_searched"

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
 * (phases, status, BenchmarkFlow), the per-flow stage unions, and the useAsyncAction names.
 */
export const FORWARDED_PROPS: Readonly<Record<string, ForwardedPropSpec>> = {
  // campaign_wallet_handoff: `new` hands an unregistered tag to the claim wizard; `existing` is a
  // sign-in or a tag already registered.
  account: enumOf("new", "existing"),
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
    // The claim server's draw of a random tag for a fresh visitor.
    "draw_tag",
    // Returning-user passkey entry (EnterAppScreen); distinct from the onboarding hand-off's enter_passkey.
    "enter",
    // The pinned sign-in behind "Find my passkey by tag" (EnterAppScreen).
    "enter:by-tag",
    "enter_passkey",
    "identity:unlock",
    // Sign out to pick another passkey from the unlock pane (UnlockGate).
    "identity:choose-passkey",
    "paylink:cancel",
    "paylink:claim",
    // Claim to an Ethereum address: the signed-in claim and the no-account cash-out.
    "paylink:claim-l1",
    "paylink:create",
    "paylink:reclaim",
    "paylink:signin",
    "paylink_settle",
    "pending_retry",
    // ULT-777: the feed-side manual registration sweep.
    "registration_deposit",
    "request-link:remove",
    "reregister_check",
    // A Savings move's burn, from the Move sheet.
    "savings:move",
    "unlock_access",
    // A restarted signup's pick of the backup passkey its first run added.
    "use_existing_backup",
    // An investing asset's withdrawal as ETH, from its Withdraw sheet.
    "invest:withdraw",
    // Opening the upgrade dialog.
    "upgrade:open",
    // Process manually on an old-version withdrawal no relayer sent.
    "withdraw:old-version-self-refund",
    // A withdrawal bridged out to another chain.
    "withdraw:bridge-out",
    "withdraw:submit",
    "withdrawal:self-finalize",
    "withdrawal:swap-execute",
    "withdrawal:swap-recover",
    // migration_prompted: the upgrade offer shown, accepted, swapped for Withdraw, or closed.
    "shown",
    "upgrade",
    "withdraw",
    "closed",
    // backup_intro_answered: past the intro, or back out of it.
    "continue",
    "back",
    // backup_block_action: the way out a blocked backup offered.
    "deposit",
    "activity",
    "savings",
    "migration",
    "sign_out",
  ),
  // deposit_address_shown: where the shown address came from. `pooled` is sent by older builds.
  address_source: enumOf("pool", "filling", "derived"),
  amount_bucket: enumOf("<5", "<10", "<50", "<100", "<500", "<1k", ">=1k", "any"),
  // backup_leave_prompted: stayed, or confirmed the leave or the cancel.
  answer: enumOf("stay", "confirm"),
  // backup_pay_submitted / account_history_move_ended: the passkey approvals the step asks for.
  approvals: enumOf("1", "2-3", "4+"),
  // The deposit and withdraw events and Investments: the balance the funds land in or leave, Main
  // or an investing asset by its profile id. A new investing asset adds its id here.
  asset: enumOf("main", "eth"),
  // The campaign reservation attempt lifecycle: the page load's first attempt or a later one;
  // backup_passkey_add: the add attempt in this sheet; wrapped_failed: the video's first load or a
  // retry.
  attempt: enumOf("1", "2+"),
  attempts: INT,
  // backup_rotation_phase with phase=attention: what the rotation needs.
  attention: enumOf("stranded", "route", "corrupt", "move"),
  // migration_started: the batch approvals the upgrade asks for.
  batches: INT,
  // backup_add_checked / backup_block_action: what holds a blocked backup back.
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
  // backup_add_checked: how many things hold a blocked backup back.
  blocks: enumOf("1", "2", "3+"),
  cached: BOOL,
  // node_identity_unverified: the L1 read that yielded no identity (sdk PortalIdentityCall).
  call: enumOf("eth_chainId", "ROLLUP_VERSION", "ROLLUP", "INBOX"),
  // marketing_landing_view / marketing_waitlist_joined: the visit's utm_campaign, mapped by
  // marketing-web to one of these closed values; any other tag is `other`, and an untagged visit sends none.
  // `investments` is the wallet's Investments screen, which links to the waitlist.
  campaign: enumOf("waitlist", "mobile-app", "card", "beta", "investments", "other"),
  // backup_step_failed / backup_cancelled: whether the attempt had taken the user's funding.
  charged: enumOf("nothing", "funding"),
  // marketing_cta_clicked: the link's place on the page and where it leads (marketing-web data-cta).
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
    // The redesigned homepage's other links: the waitlist strip and menu, the hero card, and the
    // sections' outside links.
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
    // The redesigned homepage's wallet links: Create account and Sign in in the nav, the phone menu
    // and the sections, and the tag picker's two routes.
    "nav_sign_in",
    "menu_wallet",
    "menu_sign_in",
    "overview_wallet",
    "savings_wallet",
    "invest_wallet",
    "start_random_wallet",
    "start_tag_wallet",
    // The waitlist pages' links, with the page in `page`.
    "waitlist_home",
    "waitlist_wallet",
    "waitlist_general",
    "waitlist_mobile_app",
    "waitlist_card",
    "waitlist_beta",
    "waitlist_privacy_policy",
    "waitlist_terms",
  ),
  // campaign_phone_help_answer: the one-tap answer to "What happened?".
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
    // Passkey policy refusals on sign-in (their report labels in wallet-features' errorCatalog.ts).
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
    "backup_envelope_failed",
    // The mobile app's sign-in or sign-up, when iOS had not verified the passkey domain for the app.
    "passkey_unverified",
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
    "passkey_refused",
    "preflight_cancelled",
    "completion_failed",
    "retry",
    // pxe_boot_failed (PxeBoot.tsx BootErrorKind).
    "mismatch",
    "profile-skew",
    "l1-unavailable",
    "l1-rpc-no-simulate",
    "unreachable",
    "corrupt",
    "other",
    // migration_step_failed (useMigrationFunnel.ts MigrationStopCode, MIGRATION_ERROR_CODES).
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
  // deposit_coin_picked: the coin picked in Add money, in lower case; any other coin is `other`.
  coin: enumOf("dai", "usdc", "usdt", "eth", "weth", "other"),
  choice: enumOf(
    "account",
    "ethereum",
    // backup_place_chosen / backup_passkey_add: where the backup passkey is saved; `none` is an
    // add with no picker, `existing` a backup the account already has, picked again.
    "phone",
    "phone-or-key",
    "key",
    "1password",
    "proton",
    "computer",
    "none",
    "existing",
  ),
  // campaign_in_app_exit and campaign_phone_help_exit: the control tapped on the card. `update_link`
  // is the Play Store link on the in-app card's update line. `try_anyway` is accepted for cached old
  // pages only; no current page sends it.
  control: enumOf(
    "open_link",
    "copy_link",
    "update_link",
    "try_anyway",
    "try_again",
    "phone_link",
    "security_key",
    // backup_failure_answered: the failure sheet's controls.
    "retry",
    "phone",
    "back",
    "cancel",
    "keys",
    "check",
    "report",
    "close",
  ),
  // With hardware_concurrency: the device class proving depends on.
  cross_origin_isolated: BOOL,
  custody_to_confirmed_ms: INT,
  // backup_place_chosen: the place the picker opened on.
  default: enumOf("phone", "phone-or-key", "key", "1password", "proton", "computer"),
  // backup_delayed: why a paid add is held: the route, the sponsor's uses, or past its time.
  delay: enumOf("route", "uses", "late"),
  // backup_passkey_*: the backup passkey cannot be read by any other device.
  device_bound: BOOL,
  duration_ms: INT,
  deposit_intent: BOOL,
  // docs_page_depth: the percent of the page's article shown so far; wrapped_watched: the percent
  // of the Wrapped video played.
  depth: enumOf("25", "50", "75", "100"),
  // savings_move_completed: into Savings, or out of it to the wallet.
  direction: enumOf("in", "out"),
  // docs_*: the docs page read, measured or searched from.
  doc: enumOf(...DOCS_PAGES),
  enclave_ms: INT,
  // backup_add_checked: what a tap of the add found: ready, or the sheet that holds it.
  entry: enumOf("ready", "blocked", "low_balance", "unavailable", "first_passkey", "unreadable"),
  // backup_intro_answered: the most the add takes from paying, once read.
  eta: enumOf("<5m", "<15m", "<30m", ">=30m"),
  // backup_recovery: the funding arrived after the backup was added.
  extra: BOOL,
  // backup_pay_submitted: whether the faster speed was offered.
  faster: enumOf("offered", "blocked", "none"),
  fee_waived: BOOL,
  flavor: enumOf("direct", "email", "zk"),
  // docs_searched: whether the site search found anything. The search's words are not exported.
  found: BOOL,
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
    // screening_blocked from the past-user check (VerifyPastUserModal).
    "past-user",
  ),
  fresh: BOOL,
  // backup_sheet_opened: where the backup sheet opened from; backup_cancelled: where it was
  // cancelled.
  from: enumOf(
    "home_card",
    "settings_card",
    "settings_row",
    "activity",
    "cancel",
    "failure_sheet",
    "check_passkeys",
  ),
  // docs_page_viewed: the docs page read before this one in the same tab.
  from_doc: enumOf(...DOCS_PAGES),
  // docs_page_viewed: the page was opened from a search result.
  from_search: BOOL,
  // migration_resumed: time since the stopped upgrade's last activity in this browser.
  gap_ms: INT,
  fulfills_request: BOOL,
  // Connected-wallet send vs an external transfer detected by the funding poll.
  funding: enumOf("wallet", "external"),
  // The core count; see cross_origin_isolated.
  hardware_concurrency: INT,
  // account_history_checked with result=found: where the earlier address's funds are.
  holdings: enumOf("main", "savings", "both"),
  // campaign_in_app_*, and campaign_landing_view / campaign_reserved with `via`: the platform and
  // app whose built-in browser showed the card.
  in_app: enumOf("ios_x", "ios_other", "android_x", "android_other"),
  // send_submitted: the send left the device but its receipt was not back when the sheet closed.
  in_flight: BOOL,
  // marketing_waitlist_joined: the interests the signup named, or the one its campaign page implies.
  interest_app: BOOL,
  interest_beta: BOOL,
  interest_card: BOOL,
  kernel_witgen_ms: INT,
  // registration_deposit_shown: which registration schedule the ask was quoted on;
  // campaign_wallet_handoff: which route the hand-off carries; the withdraw exit modals: which
  // flow the record belongs to.
  kind: enumOf(
    "standard",
    "earned_tag",
    "withdraw",
    "savings",
    "paylink",
    // migration_step_failed (useMigrationFunnel.ts MigrationFailKind).
    "user",
    "plan",
    "chain",
    "fee",
    "network",
    "check",
    "error",
    // backup_step_failed: why the step failed.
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
    // backup_leave_prompted: leaving the sheet, or cancelling the backup.
    "leave",
    "cancel",
  ),
  // backup_step_failed: a passkey was saved on the device that the account never lists.
  leftover: BOOL,
  // migration_prompted / migration_started: old versions whose funds the upgrade moves; 0 is
  // an account update alone.
  legs: INT,
  // profile_rollup_skew: the portal's rollup version.
  l1_version: INT,
  l1_wait_ms: INT,
  // marketing_tag_suggestion_tapped: which of the picker's suggestions, left to right.
  position: enumOf("1", "2", "3"),
  // backup_add_checked: on a ready add, the open paylinks it takes back.
  links: enumOf("0", "1", "2+"),
  // marketing_waitlist_joined: the list the page joins, as POST /v1/waitlist names it.
  list: enumOf("general", "app", "card", "beta"),
  // withdraw_opened: the withdraw screen opened (`picker` only when it shows on its own).
  method: enumOf("picker", "existing", "fresh", "etherfi"),
  mode: enumOf("create", "enter"),
  // passkey_by_tag_lookup_resolved: the account holds more keys than the one pinned.
  more_keys: BOOL,
  // Whether onboarding_completed ended with a claimed tag; nameless wallets complete without one.
  named: BOOL,
  // deposit_coin_picked: the coin picked on Ethereum, or on a network that bridges it there.
  network: enumOf("ethereum", "other"),
  notes_used: INT,
  // marketing_landing_view / marketing_cta_clicked on /welcome-back: the past-user paylinks' count
  // as the page showed it (marketing-web pastUsers/offer.ts), `loading` before its first read.
  offer: enumOf("left", "claimed", "unavailable", "loading"),
  // backup_place_chosen: how many places the picker offered.
  options: INT,
  // campaign_phone_help_* and onboarding_phone_handoff_*: the laptop's OS family, in
  // passkey_ceremony's values.
  os: enumOf("ios", "macos", "android", "windows", "linux", "chromeos", "unknown"),
  // admission_checked ("unreachable" is the wire name for a failed verify transport), how a
  // backup passkey add or sign-in ended, an unreadable backup rotation's latest funding, and how
  // the move of the funds at the account's earlier address ended.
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
  // campaign_landing_view: the plain landing vs the invite-redirect arrival. marketing_landing_view:
  // `welcome_back` on the past-user offer's page and the four waitlist pages, which also mark their
  // marketing_cta_clicked; the landing page sends none.
  page: enumOf("landing", "invite", "welcome_back", "waitlist", "mobile_app", "card", "beta"),
  // campaign_wallet_handoff with transport=plain: why the link carries no sealed material.
  plain_reason: enumOf(
    "sign_in",
    "no_material",
    "seal_pending",
    "seal_failed",
    "no_shared_domain",
    "error",
  ),
  // registration_lapsed: how far the lapsed reservation got ("none" = no pending record), and the
  // backup events' rotation phase ("none" before a record exists).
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
  // backup_intro_answered: the sheet offers a place picker.
  picker: BOOL,
  pooled: BOOL,
  // backup_rotation_phase: time since the previous reported phase.
  prev_phase_ms: INT,
  prev_stage_ms: INT,
  // backup_passkey_add: the creation itself returned key material, with no second prompt.
  prf_at_create: BOOL,
  // backup_passkey_*: the manager that holds the backup passkey.
  provider: { kind: "enum", values: new Set(PASSKEY_PROVIDERS) },
  // request_paid: paid from an Ethereum wallet rather than the zk.money balance;
  // backup_passkey_sign_in: the sign-in screen or the unlock.
  route: enumOf("ethereum", "enter", "unlock"),
  // profile_rollup_skew: the profile's rollup version.
  profile_version: INT,
  proving_ms: INT,
  // RecoveryReason (DepositExitModal) and SwapExitReason (SwapExitModal), plus the registration
  // self-sweep. `stuck` is shared; the two exits differ on whether the escrow can still fill. A
  // refused backup_passkey_add carries passkey-web's BACKUP_REFUSAL_KINDS.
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
    // A refused pick of a backup passkey the account already has also carries
    // EXISTING_BACKUP_REFUSAL_KINDS: no-prf and unverified above, and these.
    "sign-up",
    "other-account",
  ),
  // The deposit funnel events of a registration deposit, which the deposit funnel leaves out.
  registration: BOOL,
  // account_history_checked: what the check of the account's earlier address found.
  result: enumOf("empty", "found", "unclaimed", "incomplete"),
  // campaign_wallet_handoff: the campaign screen the user left from.
  screen: enumOf(
    "tag_reserved",
    "granted",
    "verified",
    "tag_claimed",
    "landing",
    "name_sheet",
    // backup_sheet_opened: the backup sheet's first screen.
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
  // marketing_section_viewed: the page section seen (marketing-web data-section).
  // marketing_landing_view: the referring site, mapped by marketing-web from the referrer's host to
  // one of these names; any other site is `other`, and zk.money's own hosts or no referrer send none.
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
    // The previous homepage's sections, which a cached page still sends.
    "demo",
    "how",
  ),
  // migration_completed: page loads that saw the upgrade between its start and its end.
  sessions: INT,
  // split_created: how many payers the split lists besides its requester.
  shares: enumOf("1", "2", "3", "4", "5+"),
  // backup_failure_answered: the failure sheet shown.
  sheet: enumOf("closed", "refused", "changed", "failed", "fees", "damaged", "mismatch"),
  // campaign_phone_help_*: how long the passkey request was open before it closed.
  sheet_open: enumOf("under_10s", "10s_plus"),
  // campaign_phone_help_*: the route chosen in the app before the sheet closed.
  sheet_route: enumOf("phone_qr", "security_key"),
  simulation_ms: INT,
  // Time from a withdrawal's start, before its proof, to its L1 leg becoming finalizable
  // (withdrawFunnel).
  since_confirm_ms: INT,
  // migration_stage: time from the upgrade's start to its first entry into the stage;
  // backup_rotation_phase: time from the backup attempt's creation.
  since_start_ms: INT,
  // request events (contact|link|pay_page) + the campaign acquisition-channel taxonomy (ULT-775;
  // launch-campaign-web lib/traffic-source/constants.ts is the minting rule) + marketing-web's
  // landing source, in the wallet's TrafficSource values, and `wallet` for a visit from a link inside
  // the wallet app (utm_source=wallet).
  // migration_prompted / migration_started / migration_step_failed: the old deployments' labels,
  // joined with "+" (useMigrationFunnel.ts migrationSource).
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
  // backup_pay_submitted: the speed picked.
  speed: enumOf("standard", "faster"),
  // request_opened / request_paid / request_declined: the request is a split bill's share.
  split: BOOL,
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
    // migration_stage / migration_resumed (useMigrationFunnel.ts MigrationStage); `check` is a stop
    // before any run.
    "preparing",
    "awaiting_messages",
    "subscribing",
    "recovering",
    "arriving",
    "waiting",
    "check",
  ),
  // backup_recovery: where the funding held at a backup's deposit address stands.
  state: enumOf("held", "sent", "recovered", "empty"),
  // tx_timing outcomes + campaign_name_checked verdicts.
  status: enumOf("ok", "incomplete", "failed", "available", "taken", "blocked"),
  // migration_step_failed: the stage the upgrade stopped in (useMigrationFunnel.ts MigrationStage).
  step: enumOf(
    "check",
    "preparing",
    "broadcasting",
    "awaiting_messages",
    "subscribing",
    "recovering",
    "arriving",
    "waiting",
    // backup_step_failed: the backup step that failed.
    "add",
    "approve",
    "fund",
    "move",
    "cancel",
    "recover",
    "finish",
  ),
  sync_ms: INT,
  // paylink_visitor_chose: whether the network offered to pay the visitor's registration.
  // marketing_tag_checked / marketing_tag_claim_clicked: what the picker's check said. `unknown` is
  // an answer the page could not read. Never the tag.
  tag_result: enumOf("available", "taken", "invalid", "unknown"),
  ticket: BOOL,
  time_to_claim: enumOf("<1h", "<1d", "<1w", ">=1w", "out_of_order"),
  total_duration_ms: INT,
  total_ms: INT,
  // campaign_wallet_handoff: whether the link carries the sealed material.
  transport: enumOf("sealed", "plain"),
  // campaign_wallet_handoff: a click, or a departure nobody clicked.
  trigger: enumOf("click", "auto"),
  // backup_rotation_unreadable: the row marks funds held at its deposit address.
  unswept: BOOL,
  user_witgen_ms: INT,
  // savings_move_completed: Sky's savings, or a vault by the profile's id.
  vault: enumOf("sky", "steakhouse-usdc"),
  // campaign_landing_view / campaign_reserved: a page load reached from the in-app card's link
  // outside an app's browser, or a phone's page load reached from the laptop help card's link.
  // `try_anyway` is accepted for cached old pages only; no current page sends it.
  via: enumOf("in_app_card", "try_anyway", "phone_link"),
  viewport: enumOf("sm", "md", "lg"),
  // campaign_in_app_*: before any passkey request, or after a request failed in a browser the rule
  // missed. `after_override` is accepted for cached old pages only; no current page sends it.
  when: enumOf("up_front", "after_override", "after_miss"),
  // backup_place_chosen: the Windows 10 warning showed.
  windows10_warning: BOOL,
  // backup_passkey_add: the Windows release from Client Hints, never the build.
  windows_release: enumOf("10", "11"),
}

const FORWARDED_INT_MAX = 1e13

/**
 * Positive boundary for the PostHog export: each value must fit its key's declared domain.
 * Everything else — unknown keys, nested objects, out-of-enum strings, unbounded numbers — stays
 * in Postgres and never leaves.
 */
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

// Envelope grammars. The analytics id is a crypto.randomUUID() — anything else (including a 0x
// address, which is hex too) forwards as "anonymous". The app version forwards only when it has a
// declared version's shape (FORWARDED_APP_VERSION); platform is the closed client set.
export const FORWARDED_DISTINCT_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
/** The mobile app's wallet page, on each phone platform. */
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

/**
 * Exported build identities (shared with the paylink forwarder): `dev`, the campaign's `1`, and a
 * semver release such as the mobile app's `0.0.1`, so a new release needs no change here. Any
 * other value, including the baked 40-hex commit SHA, drops: shape rules can't tell a SHA from an
 * unprefixed address, and a hex pass-through, even truncated, is a chunked-exfiltration channel
 * (five 8-hex events reassemble an address under one analytics id). A release is digits only:
 * three numbers and an optional alpha, beta or rc number, each of at most four digits, so no
 * address or SHA fits that shape. Its at most 16 chosen digits are more than one forwarded int prop
 * holds (below FORWARDED_INT_MAX, 13 digits), but a consented event can already carry every int
 * prop in FORWARDED_PROPS, so a release gives a client no new kind of room. Build identity for
 * deployed SHAs lives in Postgres only. The mobile app declares its release with its build number
 * as build metadata (`0.0.1+202611271002`): the release forwards, and the build number stays in
 * Postgres.
 */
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

/**
 * Set only by the wallet's /svc proxy, from CloudFront's viewer country and first-level region
 * (iac/modules/app-tier/modules/web-wallet/lambda/index.mjs); only that proxy holds the ingest key.
 */
export const VIEWER_GEO_HEADER = "x-viewer-geo"

/** Payload and PostHog keys only the server writes: `geo_country` is `CC`, `geo_region` `CC-RRR`. */
export const VIEWER_GEO_PROPS: readonly string[] = ["geo_country", "geo_region"]

const VIEWER_GEO = /^([A-Z]{2})(?:-[A-Z0-9]{1,3})?$/

export function viewerGeo(header: string | undefined): Record<string, string> {
  const match = header?.match(VIEWER_GEO)
  if (!match) return {}
  return match[0] === match[1]
    ? { geo_country: match[1] }
    : { geo_country: match[1], geo_region: match[0] }
}

/**
 * The envelope the wallet's consent-gated `fireEvent` sends, from the web wallet or the mobile
 * app's wallet page. The API cannot see consent; the wallet enforces it, and any client can send
 * this shape.
 */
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

/**
 * Set only by the wallet's /svc proxy on the usage events route: the viewer's User-Agent, since the
 * proxy's own request carries the proxy's (iac/modules/app-tier/modules/web-wallet/lambda/index.mjs).
 * Read only into the marketing pings' buckets, never stored.
 */
export const VIEWER_USER_AGENT_HEADER = "x-viewer-user-agent"

/** PostHog keys the API writes on marketing-web's pings, read from the viewer's User-Agent. */
export const MARKETING_DEVICE_PROPS: readonly string[] = ["device_class", "browser_family"]

/** The device and browser buckets of a marketing-web ping; nothing for any other platform. */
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

/** `passkey_ceremony` props and their allowed values. */
export const PASSKEY_CEREMONY_ENUM_PROPS: ReadonlyMap<string, ReadonlySet<string>> = new Map(
  Object.entries(CEREMONY_ENUM_PROPS).map(
    ([key, values]) => [key, new Set<string>(values)] as const,
  ),
)

/** `passkey_ceremony` props that carry a whole number, with its inclusive range. */
export const PASSKEY_CEREMONY_INTEGER_PROPS: ReadonlyMap<string, readonly [number, number]> =
  new Map(Object.entries(CEREMONY_INTEGER_PROPS))

const PASSKEY_PLATFORMS: ReadonlySet<string> = new Set(PASSKEY_TELEMETRY_PLATFORMS)
/** The wallet front that carries no identifier: its build version is stored and never exported. */
export const PASSKEY_SIGNUP_PLATFORM = "web-signup"

/** Takes envelope values of any type; the projection keeps only the valid ones. */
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
  /**
   * Present on rows stored at one UTC hour: the instant whose hour Postgres truncates, or null for
   * its own clock. Absent on every other row, which takes the column default.
   */
  hour_of?: string | null
}

/** Vocabulary props only; `flow` only on wallet rows, the one front that sends it. */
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

/** Platform only from the passkey platforms; app version only in that platform's grammar. */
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

/**
 * The only form in which a `passkey_ceremony` request is stored or forwarded, on every platform:
 * vocabulary props, no user agent, a session id only from the wallet, and an app version only in
 * its platform's grammar.
 */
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

// `ticket`: a golden-ticket signup, started on the payment link that pays for it.
const ENTRY = enumOf("direct", "link", "invite", "ticket")

/**
 * The landing's link and source (web-wallet lib/trafficSource.ts), on every acquisition step.
 * `invite` as a source is an older build's.
 */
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

/**
 * The onboarding stream (internal-docs/analytics/signup-funnel-events.md), the wallet's hand-off diagnostics
 * and its daily wallet ping: each event's props and their domains. Sent before any consent answer,
 * or whatever it is, so they are kept like a signup passkey result: no identifier, no user agent,
 * the UTC hour.
 */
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
    // `entry` only on a ticket signup's passkey requests; a drawn Create wallet click sends none.
    onboarding_create_attempted: { attempt: enumOf("1", "2+"), entry: ENTRY, ...ATTRIBUTION },
    onboarding_tag_drawn: { shuffle: BOOL },
    // The past-user check's end: how it ended, and whether it earned a paylink still unclaimed.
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
    // The ticket proof's phases.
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
    // `resumed`: the account's passkey was not made on this signup screen, as when a pending
    // registration or a ticket signup from an earlier visit completes.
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
    // One per wallet page load a hand-off reached: sealed material taken, refused, or absent.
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
    // One per campaign hand-off whose account the wallet adopted: where the key came from.
    handoff_adopted: {
      key_source: enumOf("handoff", "cache", "ceremony"),
      material: enumOf("accepted", "none"),
    },
    // The in-app browser card, before any passkey request (up_front) or after one failed
    // (after_miss), on the enter page or the sign-up. Displays and taps, never people.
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
    // The sign-up sheet's hand-off to the phone where the computer can't reach one: every showing
    // of its QR code, and every control tapped. Displays and taps, never people, and never the link.
    onboarding_phone_handoff_shown: { os: FORWARDED_PROPS.os },
    onboarding_phone_handoff_exit: {
      os: FORWARDED_PROPS.os,
      control: enumOf("copy_link", "back"),
    },
    // At most one per browser per UTC day, once a wallet's account opens, whatever the consent
    // answer: the all-user count of daily wallets. It carries no props.
    wallet_opened: {},
  }),
)

/**
 * The fronts whose onboarding rows keep their platform: the wallet's signup front, and the mobile
 * app's wallet page on iOS and Android. Each keeps its build version in Postgres; only the app's
 * listed release also reaches PostHog.
 */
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

/**
 * The only form in which an onboarding event is stored: vocabulary props, no session id and no
 * user agent whatever the envelope claims, an onboarding platform or none, and its build version.
 */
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

/**
 * Truncated by Postgres in UTC, so neither an API replica's clock nor the session time zone can
 * place a row in another hour than the one the forward job reads it from.
 */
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
  // Never log the body — issue paths only.
  console.warn("[events] invalid body:", error.issues.map((i) => i.path.join(".")).join(","))
  res.status(400).json({ error: "invalid event" })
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

/** Rate-limit key for a caller. Limited routes sit behind the metrics-key gate, which only the /svc proxy holds, so
 * the viewer address its edge stamps is trusted; without it every caller behind one CloudFront hop shares a bucket. */
export function viewerKey(req: Request): string {
  return ipKey(req.header(VIEWER_IP_HEADER)?.trim() || req.ip || "unknown")
}

// One onboarding session emits ~15 events; this leaves room for a crowd behind one shared address.
const eventsLimiter = rateLimit({
  windowMs: 60_000,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: viewerKey,
  message: { error: "Too many events" },
})

// Aggregate backstop: bounds total ingest even when per-IP buckets are rotated.
const globalLimiter = rateLimit({
  windowMs: 60_000,
  max: 10_000,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: () => "global",
  message: { error: "Ingest at capacity" },
})

/** `now` overrides the database clock for the stored hour; production leaves it to Postgres. */
export function createEventsRouter(
  pool: Pool,
  posthog?: PosthogForwarder,
  now?: () => Date,
): Router {
  const router = Router()

  // ponytail: single-event POST; add an array body if volume ever matters.
  router.post("/", globalLimiter, eventsLimiter, async (req, res) => {
    // PostHog orders events by this; unset, it stamps each buffered batch's arrival.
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
        // Kept at the UTC hour; posthog/passkeyForward.ts sends it once that hour has closed.
        row.hour_of = now?.().toISOString() ?? null
      }
    } else if (ONBOARDING_EVENT_PROPS.has(req.body?.event)) {
      // Chosen by name alone: no envelope routes an onboarding event to the generic path.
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
        // Browser/OS breakdowns come from the User-Agent request header, not the client body.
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
    // The stored row and its PostHog copy carry the same country and region, or neither.
    const geo = isConsentedWalletEvent(row) ? viewerGeo(req.get(VIEWER_GEO_HEADER)) : {}
    row.payload = { ...row.payload, ...geo }
    if (capture) capture.properties = { ...capture.properties, ...geo }
    try {
      await insertEvent(pool, row)
      // Dual-write AFTER the authoritative insert; capture() never throws, so the response and
      // the row can't be affected by a PostHog outage. Allowlisted events only, sanitized props.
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
