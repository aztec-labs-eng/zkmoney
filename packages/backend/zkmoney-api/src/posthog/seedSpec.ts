/**
 * PostHog dashboards-as-code: every panel in internal-docs/analytics/dashboards.md (wallet funnels) and its
 * campaign companion (the ULT-773/ULT-777 waves), expressed as query-API insight definitions.
 * seed.ts upserts these into the shared project; editing this file and re-running the seed is the
 * supported way to change a seeded panel — UI edits to seeded panels are overwritten on the next
 * run.
 *
 * Two funnel shapes on purpose. Wallet events carry a per-device anonymous id, so real PostHog
 * funnel insights work. Campaign pings share one distinct_id ("anonymous" — identifier-free by
 * construction) and forwarded facts share the constant "campaign", so a person-funnel over them
 * would collapse to a single user: their "funnels" are HogQL day-level count ratios instead —
 * counts, not people, matching the privacy design.
 */

import {
  PASSKEY_CEREMONY_ENUM_PROPS,
  PASSKEY_TELEMETRY_PLATFORMS,
} from "@obsidion/core/passkeyTelemetry"

export interface InsightSpec {
  name: string
  /** Names this insight was seeded under before; a reseed renames such an insight in place. */
  formerNames?: string[]
  description: string
  query: Record<string, unknown>
}

export interface DashboardSpec {
  name: string
  /** Names this dashboard was seeded under before; a reseed renames such a dashboard in place. */
  formerNames?: string[]
  description: string
  insights: InsightSpec[]
}

/** Tag stamped on every seeded dashboard and insight; how the seeder finds its own objects. */
export const SEED_TAG = "seeded"

/** PostHog refuses an insight whose description runs past this. */
export const INSIGHT_DESCRIPTION_MAX_LENGTH = 400

/**
 * Every event a seeded panel may reference. The authority is zkmoney-api's FORWARDED_EVENTS
 * allowlist (plus the paylink degraded copy's synthetic `paylink_funnel` and the campaign facts
 * forwarder's `campaign_*` fact names); the test suite holds this list and the spec together.
 */
export const KNOWN_EVENTS: ReadonlySet<string> = new Set([
  // Wallet /events passthrough.
  "pxe_boot_completed",
  "pxe_boot_failed",
  "node_identity_unverified",
  "profile_rollup_skew",
  "tx_timing",
  "landing_viewed",
  "onboarding_started",
  "login_opened",
  "login_succeeded",
  "login_failed",
  "onboarding_handle_checked",
  "past_user_check",
  "onboarding_account_created",
  "onboarding_tag_claimed",
  "onboarding_tag_custody",
  "onboarding_oxide_stage",
  "golden_ticket_proof",
  "onboarding_completed",
  "wallet_entered",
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
  "invest_opened",
  "invest_asset_opened",
  "deposit_coin_picked",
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
  // Campaign crossing + registration deposit (ULT-777).
  "registration_terms_accepted",
  "registration_deposit_shown",
  "registration_deposit_funded",
  "registration_deposit_swept",
  "registration_lapsed",
  "onboarding_create_attempted",
  "onboarding_tag_drawn",
  "onboarding_failed",
  "registration_deposit_opened",
  "name_sheet_opened",
  "name_route_chosen",
  "tag_change_opened",
  "tag_change_route_chosen",
  "tag_change_confirmed",
  "tag_change_funded",
  "tag_change_registered",
  "tag_change_abandoned",
  "passkey_by_tag_lookup_resolved",
  // Campaign waitlist pings (ULT-774).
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
  // Reminder email clicks (ULT-1048).
  "campaign_reminder_clicked",
  // The in-app browser card: shown, and a control tapped.
  "campaign_in_app_shown",
  "campaign_in_app_exit",
  // The laptop help card after a closed passkey sheet: shown, a control tapped, and an answer.
  "campaign_phone_help_shown",
  "campaign_phone_help_exit",
  "campaign_phone_help_answer",
  // Campaign forwarded facts (ULT-776).
  "campaign_signup",
  "campaign_access_granted",
  "campaign_tag_earned",
  "campaign_reward_awarded",
  "campaign_eligibility_claimed",
  "campaign_invite_visited",
  "campaign_invite_converted",
  "campaign_invite_reserved",
  "campaign_push_delivered",
  "campaign_push_clicked",
  // Paylink degraded copy (synthetic event name, §2.3).
  "paylink_funnel",
  // Passkey results from the campaign and the wallet.
  "passkey_ceremony",
  // The wallet's identifier-free hand-off diagnostics, sent by the hourly job.
  "handoff_received",
  "handoff_adopted",
  // The wallet's in-app browser card: first display per page load per moment, and each control tapped.
  "onboarding_in_app_shown",
  "onboarding_in_app_exit",
  // The sign-up sheet's hand-off to the phone where the computer can't reach one: every showing of
  // its QR code, and each control tapped.
  "onboarding_phone_handoff_shown",
  "onboarding_phone_handoff_exit",
  // The v5 to v6 upgrade funnel (consented).
  "migration_prompted",
  "migration_started",
  "migration_stage",
  "migration_step_failed",
  "migration_resumed",
  "migration_completed",
  // The backup passkey flow (consented).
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
  // The 2026 Wrapped pill and video (consented).
  "wrapped_shown",
  "wrapped_opened",
  "wrapped_watched",
  "wrapped_shared",
  "wrapped_dismissed",
  "wrapped_failed",
])

/** Event properties referenced by seeded analytics panels. */
export const KNOWN_PROPS: ReadonlySet<string> = new Set([
  "platform",
  "app_version",
  "account",
  "action",
  "amount_bucket",
  "asset",
  "choice",
  "claim_status",
  "code",
  "coin",
  "cta",
  "section",
  "list",
  "campaign",
  "tag_result",
  "position",
  "referrer",
  // Set by the API on marketing-web's pings from the User-Agent (routes/events.ts MARKETING_DEVICE_PROPS).
  "device_class",
  "browser_family",
  "doc",
  "from_doc",
  "from_search",
  "depth",
  "found",
  "custody_to_confirmed_ms",
  "deposit_intent",
  "duration_ms",
  "enclave_ms",
  "entry",
  "channel",
  "fee_waived",
  "flow",
  "fulfills_request",
  "funding",
  "kernel_witgen_ms",
  "kind",
  "l1_wait_ms",
  "lane",
  "more_keys",
  "named",
  "outcome",
  "offer",
  "link",
  "page",
  "phase",
  "pooled",
  "address_source",
  "registration",
  "method",
  "prev_stage_ms",
  "proving_ms",
  "wasm_ms",
  "witness_ms",
  "backend_ms",
  "prove_ms",
  "total_ms",
  "reason",
  "referred",
  "simulation_ms",
  "since_confirm_ms",
  "shares",
  "source",
  "speed",
  "split",
  "stage",
  "status",
  "step",
  "surface",
  "sync_ms",
  "ticket",
  "mode",
  "time_to_claim",
  "total_duration_ms",
  "trigger",
  "type",
  "user_witgen_ms",
  "viewport",
  "awarded",
  "camp",
  "category",
  "screen",
  "transport",
  "plain_reason",
  "receipt",
  "rejection",
  "key_source",
  "material",
  "ceremony",
  "provider",
  "credential_created",
  "backup_eligible",
  "reported_rk",
  "route",
  "prompts",
  "attempt",
  "shuffle",
  "elapsed",
  "device_class",
  "os",
  "os_major",
  "os_minor",
  "max_touch_points",
  "prf_requested",
  "prf_first",
  "prf_first_len",
  "prf_second",
  "prf_second_len",
  "browser",
  "browser_major",
  "when",
  "in_app",
  "control",
  "via",
  "phone_reach",
  "sheet_open",
  "sheet_route",
  "close_answer",
  "batches",
  "gap_ms",
  "legs",
  "sessions",
  "since_start_ms",
  "step",
  "answer",
  "block",
  "default",
  "delay",
  "faster",
  "prev_phase_ms",
  "result",
  "state",
  // Set by the API on consented wallet events only (routes/events.ts VIEWER_GEO_PROPS).
  "geo_country",
  "geo_region",
])

/** Every `passkey_ceremony` prop value and platform, which seeded HogQL may quote. */
export const KNOWN_VALUES: ReadonlySet<string> = new Set<string>([
  ...PASSKEY_TELEMETRY_PLATFORMS,
  ...Object.values(PASSKEY_CEREMONY_ENUM_PROPS).flat(),
])

/** Wallet usage prop values that seeded HogQL quotes, from zkmoney-api's FORWARDED_PROPS. */
export const WALLET_VALUES: ReadonlySet<string> = new Set([
  "contact",
  "pay_page",
  "withdraw",
  "savings",
  "paylink",
])

/** Signup stream prop values that seeded HogQL quotes, from zkmoney-api's ONBOARDING_EVENT_PROPS. */
export const ONBOARDING_VALUES: ReadonlySet<string> = new Set([
  "ticket",
  // Acquisition channels and sources (routes/events.ts ATTRIBUTION); `unknown` labels older builds.
  "paylink",
  "request_link",
  "split_link",
  "pay_page",
  "invite",
  "site",
  "none",
  "x-post",
  "x-ads",
  "email",
  "search",
  "telegram",
  "discord",
  "reddit",
  "other",
  "direct",
  "unknown",
  "welcome_back",
  // A signup that made a new account, not a recovery.
  "create",
  // Past-user check outcomes and the route a past user's name takes.
  "passed",
  "linked",
  "claimed",
  "not_found",
  "blocked",
  "unsigned",
  "failed",
  "past_user",
])

/** The website's Create account links: every link into the wallet but Sign in. */
const SITE_CREATE_CTAS = [
  "nav_wallet",
  "menu_wallet",
  "hero_wallet",
  "tag_card_wallet",
  "overview_wallet",
  "savings_wallet",
  "invest_wallet",
  "start_random_wallet",
  "start_tag_wallet",
  "closing_wallet",
  "footer_wallet",
  "waitlist_wallet",
]

/** The website's Sign in links. */
const SITE_SIGN_IN_CTAS = ["nav_sign_in", "menu_sign_in"]

const quoted = (values: readonly string[]) => values.map((value) => `'${value}'`).join(", ")

/**
 * Campaign prop values that seeded HogQL quotes: ping values from zkmoney-api's FORWARDED_PROPS,
 * the wallet hand-off diagnostics' HANDOFF_EVENT_PROPS, and the facts forwarder's `camp`
 * (launch-campaign-web src/api/campaignStatus.ts CAMP).
 */
export const CAMPAIGN_VALUES: ReadonlySet<string> = new Set([
  "new",
  "auto",
  "standard",
  "earned_tag",
  "sealed",
  "plain",
  "sign_in",
  "accepted",
  "rejected",
  "handoff",
  "cache",
  "ceremony",
  "zkmoney",
  "invites",
  // The welcome-back page's offer and its Verify button.
  "left",
  "welcome_back_verify",
  // The website's links into the wallet (marketing-web data-cta).
  ...SITE_CREATE_CTAS,
  ...SITE_SIGN_IN_CTAS,
])

const PING_ENVELOPE = ["platform", "app_version", "metrics_environment"]
const FACT_ENVELOPE = ["metrics_environment"]

/**
 * The properties each campaign event carries (launch-campaign-web src/lib/metrics.ts and
 * src/api/factsForward.ts). A dashboard property filter drops every event that lacks the property,
 * so a ratio whose numerator lacks a property its denominator carries turns that filter into a false
 * zero. The seed test checks every campaign ratio against these sets.
 */
export const CAMPAIGN_EVENT_PROPS: Readonly<Record<string, readonly string[]>> = {
  // `via` is sent only on a load reached from the in-app card's or the laptop help card's link;
  // `in_app` only from the in-app card's.
  campaign_landing_view: [...PING_ENVELOPE, "source", "page", "via", "in_app"],
  campaign_name_checked: [...PING_ENVELOPE, "status"],
  campaign_reserve_attempted: [...PING_ENVELOPE, "attempt"],
  campaign_reserve_started: [...PING_ENVELOPE, "attempt"],
  // `via` is sent only after either card's link; `in_app` not after the laptop's.
  campaign_reserved: [...PING_ENVELOPE, "attempt", "fee_waived", "via", "in_app"],
  campaign_reserve_failed: [...PING_ENVELOPE, "attempt", "code"],
  campaign_queue_viewed: PING_ENVELOPE,
  campaign_granted_seen: PING_ENVELOPE,
  campaign_verified_seen: PING_ENVELOPE,
  campaign_tag_claimed_seen: PING_ENVELOPE,
  // `kind` is sent only when account=new: a ratio over hand-offs must filter account on both sides.
  // `plain_reason` is sent only when transport=plain.
  campaign_wallet_handoff: [
    ...PING_ENVELOPE,
    "trigger",
    "account",
    "screen",
    "kind",
    "transport",
    "plain_reason",
  ],
  campaign_tag_switch_clicked: [...PING_ENVELOPE, "screen"],
  campaign_launch_app_clicked: PING_ENVELOPE,
  campaign_reminder_clicked: [...PING_ENVELOPE, "source"],
  campaign_in_app_shown: [...PING_ENVELOPE, "when", "in_app"],
  campaign_in_app_exit: [...PING_ENVELOPE, "when", "in_app", "control"],
  campaign_phone_help_shown: [...PING_ENVELOPE, "sheet_open", "sheet_route", "os"],
  campaign_phone_help_exit: [...PING_ENVELOPE, "sheet_open", "sheet_route", "os", "control"],
  campaign_phone_help_answer: [...PING_ENVELOPE, "sheet_open", "sheet_route", "os", "close_answer"],
  campaign_signup: [...FACT_ENVELOPE, "source", "referred"],
  campaign_access_granted: [...FACT_ENVELOPE, "lane"],
  campaign_tag_earned: [...FACT_ENVELOPE, "camp"],
  campaign_reward_awarded: [...FACT_ENVELOPE, "type"],
  campaign_eligibility_claimed: [...FACT_ENVELOPE, "category", "awarded"],
  campaign_invite_visited: FACT_ENVELOPE,
  campaign_invite_converted: FACT_ENVELOPE,
  campaign_invite_reserved: FACT_ENVELOPE,
  campaign_push_delivered: FACT_ENVELOPE,
  campaign_push_clicked: FACT_ENVELOPE,
}

/** Literals that seeded HogQL places between two values in a chart label. */
export const LABEL_SEPARATORS: ReadonlySet<string> = new Set([" · "])

interface PropFilter {
  key: string
  value: (string | boolean)[]
  operator: "exact" | "is_not"
  type: "event"
}

const where = (key: string, ...value: (string | boolean)[]): PropFilter => ({
  key,
  value,
  operator: "exact",
  type: "event",
})

/** Matches events without the value too, so rows from builds that never sent the key still count. */
const whereNot = (key: string, ...value: (string | boolean)[]): PropFilter => ({
  key,
  value,
  operator: "is_not",
  type: "event",
})

interface SeriesOpts {
  /** `dau` counts unique distinct ids — unique links on the paylink copy. */
  math?: "total" | "dau" | "avg" | "median" | "p90"
  mathProperty?: string
  filters?: PropFilter[]
  label?: string
}

/** EventsNode; event null = PostHog's "All events". */
const ev = (event: string | null, opts: SeriesOpts = {}): Record<string, unknown> => ({
  kind: "EventsNode",
  event,
  name: event ?? "All events",
  ...(opts.label ? { custom_name: opts.label } : {}),
  math: opts.math ?? "total",
  ...(opts.mathProperty ? { math_property: opts.mathProperty } : {}),
  ...(opts.filters ? { properties: opts.filters } : {}),
})

interface TrendsOpts {
  breakdown?: string[]
  interval?: "day" | "week"
  dateFrom?: string
  cumulative?: boolean
  /** Combines the series by letter, e.g. "A / B". */
  formula?: string
}

/** One lifecycle stage of the degraded paylink copy, counted as unique links. */
const paylinkStage = (stage: string, label?: string) =>
  ev("paylink_funnel", {
    math: "dau",
    filters: [where("stage", stage)],
    ...(label ? { label } : {}),
  })

export const trends = (
  series: Record<string, unknown>[],
  opts: TrendsOpts = {},
): Record<string, unknown> => ({
  kind: "InsightVizNode",
  source: {
    kind: "TrendsQuery",
    series,
    interval: opts.interval ?? "day",
    dateRange: { date_from: opts.dateFrom ?? "-30d", date_to: null },
    ...(opts.cumulative || opts.formula
      ? {
          trendsFilter: {
            ...(opts.cumulative ? { display: "ActionsLineGraphCumulative" } : {}),
            ...(opts.formula ? { formula: opts.formula } : {}),
          },
        }
      : {}),
    ...(opts.breakdown?.length
      ? {
          breakdownFilter: {
            breakdowns: opts.breakdown.map((property) => ({ type: "event", property })),
          },
        }
      : {}),
  },
})

interface FunnelOpts {
  breakdown?: string
  /** The step, from 0, whose value the breakdown takes; the first step's when unset. */
  breakdownStep?: number
  windowDays?: number
}

const funnel = (
  series: Record<string, unknown>[],
  opts: FunnelOpts = {},
): Record<string, unknown> => ({
  kind: "InsightVizNode",
  source: {
    kind: "FunnelsQuery",
    series,
    dateRange: { date_from: "-30d", date_to: null },
    funnelsFilter: {
      funnelVizType: "steps",
      funnelWindowInterval: opts.windowDays ?? 14,
      funnelWindowIntervalUnit: "day",
      ...(opts.breakdownStep !== undefined
        ? { breakdownAttributionType: "step", breakdownAttributionValue: opts.breakdownStep }
        : {}),
    },
    ...(opts.breakdown
      ? { breakdownFilter: { breakdown: opts.breakdown, breakdown_type: "event" } }
      : {}),
  },
})

/**
 * How a HogQL panel renders. Without one, PostHog picks the display itself. Charts name their x
 * column and y columns; `seriesBy` turns each value of one column into a series of the single y
 * column. `percent` marks y values (or a number's column) as 0–1 fractions.
 */
type HogqlView =
  | { display: "table" }
  | { display: "number"; column: string; percent?: boolean }
  | {
      display: "line" | "bar" | "stackedBar" | "stackedBar100"
      x: string
      y: string[]
      seriesBy?: string
      percent?: boolean
    }

const CHART_DISPLAY = {
  line: "ActionsLineGraph",
  bar: "ActionsBar",
  stackedBar: "ActionsStackedBar",
  stackedBar100: "ActionsStackedBar",
} as const

const PERCENT = { formatting: { style: "percent", decimalPlaces: 1 } }

const hogqlView = (view: HogqlView): Record<string, unknown> => {
  if (view.display === "table") return { display: "ActionsTable" }
  if (view.display === "number") {
    return {
      display: "BoldNumber",
      ...(view.percent
        ? { tableSettings: { columns: [{ column: view.column, settings: PERCENT }] } }
        : {}),
    }
  }
  return {
    display: CHART_DISPLAY[view.display],
    chartSettings: {
      xAxis: { column: view.x },
      yAxis: view.y.map((column) => ({ column, ...(view.percent ? { settings: PERCENT } : {}) })),
      ...(view.seriesBy ? { seriesBreakdownColumn: view.seriesBy } : {}),
      ...(view.display === "stackedBar100" ? { stackBars100: true } : {}),
      ...(view.seriesBy || view.y.length > 1 ? { showLegend: true } : {}),
    },
  }
}

const hogql = (query: string, dateFrom?: string, view?: HogqlView): Record<string, unknown> => ({
  kind: "DataVisualizationNode",
  source: {
    kind: "HogQLQuery",
    query: query.trim(),
    ...(dateFrom ? { filters: { dateRange: { date_from: dateFrom, date_to: null } } } : {}),
  },
  ...(view ? hogqlView(view) : {}),
})

/** Claim hand-off clicks from one campaign screen. */
const handoffClicks = (screen: string, label: string) =>
  ev("campaign_wallet_handoff", {
    filters: [where("account", "new"), where("screen", screen)],
    label,
  })

const retention = (event: string): Record<string, unknown> => ({
  kind: "InsightVizNode",
  source: {
    kind: "RetentionQuery",
    retentionFilter: {
      period: "Day",
      // Day 0 through day 30.
      totalIntervals: 31,
      retentionType: "retention_recurring",
      targetEntity: { id: event, name: event, type: "events" },
      returningEntity: { id: event, name: event, type: "events" },
    },
  },
})

/**
 * One front's weekly creation share by provider. The front is named in both halves — the weekly
 * counts and the pick of which providers to draw — so one front's providers are never ranked by the
 * other's volume. One chart per front: splitting a single chart by provider and front at once
 * doubles its series past what the chart draws.
 */
const creationShareWeekly = (front: "campaign-web" | "web-signup"): Record<string, unknown> =>
  hogql(
    `
select week, provider_group, creations, week_creations,
  round(creations / nullIf(week_creations, 0), 3) as share
from (
  select week, provider_group, creations,
    sum(creations) over (partition by week) as week_creations
  from (
    select c.week as week,
      multiIf(c.provider in ('not_reported', 'unknown'), c.provider, t.n > 0, c.provider, 'other') as provider_group,
      sum(c.n) as creations
    from (
      select toStartOfWeek(timestamp) as week, properties.provider as provider, count() as n
      from events
      where event = 'passkey_ceremony' and properties.platform = '${front}'
        and properties.ceremony = 'create' and properties.credential_created = 'yes' and {filters}
      group by week, provider
    ) c
    left join (
      select properties.provider as provider, count() as n
      from events
      where event = 'passkey_ceremony' and properties.platform = '${front}'
        and properties.ceremony = 'create' and properties.credential_created = 'yes'
        and properties.provider not in ('not_reported', 'other', 'unknown') and {filters}
      group by provider
      order by n desc, provider
      limit 4
    ) t on t.provider = c.provider
    group by week, provider_group
  )
)
where week_creations >= 5
order by week, provider_group`,
    "-90d",
    {
      display: "stackedBar100",
      x: "week",
      y: ["share"],
      seriesBy: "provider_group",
      percent: true,
    },
  )

const ONBOARDING_FAILURE_ACTIONS = [
  "unlock_access",
  "draw_tag",
  "claim_tag",
  "enter",
  "enter_passkey",
  "create_account",
  "check_pending",
  "pending_retry",
  "reregister_check",
  "identity:unlock",
]

const PAYLINK_FAILURE_ACTIONS = [
  "paylink:create",
  "paylink:claim",
  "paylink:claim-l1",
  "paylink:reclaim",
  "paylink:cancel",
  "paylink_settle",
]

/** Signup-stream rows, once each: the hourly send can repeat an hour. */
const ACQUISITION_ROWS = `
  select distinct uuid, event, timestamp, properties.mode as mode, properties.attempt as attempt,
    coalesce(properties.channel, 'unknown') as channel, coalesce(properties.source, 'unknown') as source,
    properties.page as page, properties.method as method, properties.code as code
  from events
  where event in ('landing_viewed', 'onboarding_started', 'onboarding_create_attempted',
      'onboarding_account_created', 'wallet_entered', 'login_opened', 'login_succeeded', 'login_failed')
    and {filters}`

/** Links someone shared: everything but a visit with no link. */
const REFERRED_CHANNELS =
  "('invite', 'paylink', 'ticket', 'request_link', 'split_link', 'pay_page')"

const ACQUISITION: DashboardSpec = {
  name: "Acquisition",
  description:
    "Where new users come from and how many get an account. Every step carries the landing's channel (the link type) and source (utm tag or referrer). The steps carry no identifier, so ratios are counts per week, not people. unknown is a build from before channel and source.",
  insights: [
    {
      name: "Acquisition steps by week",
      description:
        "Weekly counts: landings (first page of a tab with no account), signup screens, first Create wallet clicks, accounts with a new passkey, wallet entries, login screens and logins. accounts_per_landing divides two counts, not the same people.",
      query: hogql(
        `
select toStartOfWeek(timestamp) as week,
  countIf(event = 'landing_viewed') as landings,
  countIf(event = 'onboarding_started') as signup_screens,
  countIf(event = 'onboarding_create_attempted' and attempt = '1') as first_create_clicks,
  countIf(event = 'onboarding_account_created' and mode = 'create') as accounts,
  countIf(event = 'wallet_entered') as entered,
  countIf(event = 'login_opened') as login_screens,
  countIf(event = 'login_succeeded') as logins,
  round(accounts / nullIf(landings, 0), 3) as accounts_per_landing
from (${ACQUISITION_ROWS})
group by week order by week desc`,
        "-90d",
        { display: "table" },
      ),
    },
    {
      name: "Accounts by link type",
      description:
        "Accounts with a new passkey per week, by the link the visit landed on: paylink (with ticket, a payment link that paid for the account), request_link, split_link (a split bill's link), pay_page, invite, site (a link on zk.money's website), or none (no link, or a build from before links were recorded).",
      query: hogql(
        `
select toStartOfWeek(timestamp) as week,
  countIf(channel in ('paylink', 'ticket')) as paylink,
  countIf(channel = 'request_link') as request_link,
  countIf(channel = 'split_link') as split_link,
  countIf(channel = 'pay_page') as pay_page,
  countIf(channel = 'invite') as invite,
  countIf(channel = 'site') as site,
  countIf(channel in ('none', 'unknown')) as none
from (${ACQUISITION_ROWS})
where event = 'onboarding_account_created' and mode = 'create'
group by week order by week`,
        "-90d",
        {
          display: "stackedBar",
          x: "week",
          y: ["paylink", "request_link", "split_link", "pay_page", "invite", "site", "none"],
        },
      ),
    },
    {
      name: "Accounts by source",
      description:
        "Accounts with a new passkey per week, by where the visit came from: a utm_source tag, else the referrer's site. x is posts and ads; communities is Telegram, Discord and Reddit. The table below splits every source.",
      query: hogql(
        `
select toStartOfWeek(timestamp) as week,
  countIf(source in ('x-post', 'x-ads')) as x,
  countIf(source = 'search') as search,
  countIf(source in ('telegram', 'discord', 'reddit')) as communities,
  countIf(source = 'email') as email,
  countIf(source = 'other') as other_sites,
  countIf(source = 'direct') as direct,
  countIf(source = 'unknown') as unknown
from (${ACQUISITION_ROWS})
where event = 'onboarding_account_created' and mode = 'create'
group by week order by week`,
        "-90d",
        {
          display: "stackedBar",
          x: "week",
          y: ["x", "search", "communities", "email", "other_sites", "direct", "unknown"],
        },
      ),
    },
    {
      name: "Link types, landing to account",
      description:
        "Last 30 days per link type and source: landings, signup screens, accounts with a new passkey and logins. accounts_per_landing divides two counts, not the same people.",
      query: hogql(
        `
select channel, source,
  countIf(event = 'landing_viewed') as landings,
  countIf(event = 'onboarding_started') as signup_screens,
  countIf(event = 'onboarding_account_created' and mode = 'create') as accounts,
  countIf(event = 'login_succeeded') as logins,
  round(accounts / nullIf(landings, 0), 3) as accounts_per_landing
from (${ACQUISITION_ROWS})
group by channel, source order by accounts desc, landings desc`,
        "-30d",
        { display: "table" },
      ),
    },
    {
      name: "Referred share of accounts",
      description:
        "Share of each week's accounts with a new passkey that landed on a shared link: invite, paylink, ticket, request_link, split_link or pay_page.",
      query: hogql(
        `
select toStartOfWeek(timestamp) as week,
  countIf(channel in ${REFERRED_CHANNELS}) / count() as referred_share
from (${ACQUISITION_ROWS})
where event = 'onboarding_account_created' and mode = 'create' and channel != 'unknown'
group by week order by week`,
        "-90d",
        { display: "line", x: "week", y: ["referred_share"], percent: true },
      ),
    },
    {
      name: "Signups and logins by week",
      description:
        "Accounts with a new passkey and logins on the login screen, per week. A login inside the signup wizard with an existing passkey counts as neither.",
      query: hogql(
        `
select toStartOfWeek(timestamp) as week,
  countIf(event = 'onboarding_account_created' and mode = 'create') as signups,
  countIf(event = 'login_succeeded') as logins
from (${ACQUISITION_ROWS})
group by week order by week`,
        "-90d",
        { display: "bar", x: "week", y: ["signups", "logins"] },
      ),
    },
    {
      name: "Login failures",
      description:
        "Failed logins in the last 30 days by method (chooser or pinned) and failure code.",
      query: hogql(
        `
select method, code, count() as failures
from (${ACQUISITION_ROWS})
where event = 'login_failed'
group by method, code order by failures desc`,
        "-30d",
        { display: "table" },
      ),
    },
  ],
}

const UPGRADE_DIGEST_URL = "https://aztecprotocol.slack.com/archives/C0C9C1PE3KR"

/** The dashboard defaults to all environments, where its panels show staging's test token. */
const UPGRADE_GRAFANA_URL =
  "https://grafana.aztec-labs.com/d/oxide-observability/oxide-e28094-observability?var-env=prod&from=now-14d&to=now"

export const DASHBOARDS: DashboardSpec[] = [
  {
    name: "Onboarding",
    description:
      "Wallet signup timings and failures (internal-docs/analytics/dashboards.md §1). The signup steps carry no identifier and report whatever the analytics answer, so these panels count events, not devices; the daily step counts are on the Signup funnel dashboard. Failed actions and the passkey lookup are usage events, sent only with consent.",
    insights: [
      {
        name: "Wallet entries by source",
        formerNames: ["Entry cohorts (campaign crossing)"],
        description:
          "Signups entering the wallet (wallet_entered), by entry: direct or a shared claim link (link). Every signup reports, once per account; counts are events, not people.",
        query: trends([ev("wallet_entered", { label: "Wallet entries" })], {
          breakdown: ["entry"],
        }),
      },
      {
        name: "Completed signups",
        formerNames: ["Completions and pending tag claims"],
        description: "Completed signups.",
        query: trends([ev("onboarding_completed", { label: "Completed" })]),
      },
      {
        name: "Time before each Oxide stage",
        formerNames: ["Oxide stage laps", "Oxide stage times"],
        description:
          "Average ms from the previous Oxide stage to the start of each stage (derive, claim or broadcast). Each value is time spent before the named stage, not in it. The first stage's value is the time since the tag claim started.",
        query: trends(
          [
            ev("onboarding_oxide_stage", {
              math: "avg",
              mathProperty: "prev_stage_ms",
              label: "Average ms",
            }),
          ],
          {
            breakdown: ["stage"],
          },
        ),
      },
      {
        name: "Golden ticket proof time",
        description:
          "Median ms of each phase of the golden ticket proof on the visitor's device (wasm ready, witness solved, prover set up, proof), and of the whole proof where it finished. Counts are events, not people.",
        query: trends([
          ev("golden_ticket_proof", {
            math: "median",
            mathProperty: "wasm_ms",
            label: "Wasm ready, median ms",
          }),
          ev("golden_ticket_proof", {
            math: "median",
            mathProperty: "witness_ms",
            label: "Witness, median ms",
          }),
          ev("golden_ticket_proof", {
            math: "median",
            mathProperty: "backend_ms",
            label: "Prover setup, median ms",
          }),
          ev("golden_ticket_proof", {
            math: "median",
            mathProperty: "prove_ms",
            label: "Proof, median ms",
          }),
          ev("golden_ticket_proof", {
            math: "median",
            mathProperty: "total_ms",
            filters: [where("status", "ok")],
            label: "Whole proof, median ms",
          }),
        ]),
      },
      {
        name: "Onboarding failures",
        description:
          "Failed onboarding and sign-in actions, by failure code. enter is a returning user signing in with a passkey. Only browsers that already agreed to analytics report, so a new user's signup failures are mostly missing here; they are on the Signup funnel's Failed signup steps.",
        query: trends(
          [
            ev("action_failed", {
              label: "Failed actions",
              filters: [where("action", ...ONBOARDING_FAILURE_ACTIONS)],
            }),
          ],
          { breakdown: ["code"] },
        ),
      },
      {
        name: "Tag confirmation delay",
        formerNames: ["Tag custody → confirmed lag"],
        description:
          "Average time from the registration deposit being funded to the tag's confirmation on the Registry. A tag registered without a deposit sends no value.",
        query: trends([
          ev("onboarding_tag_claimed", {
            math: "avg",
            mathProperty: "custody_to_confirmed_ms",
            label: "Average ms",
          }),
        ]),
      },
      {
        name: "Find my passkey by tag",
        description:
          "Tag lookups that found the passkey, next to failed lookups by failure code. Lookups run on the sign-in screen, so only browsers that already agreed to analytics report.",
        query: trends(
          [
            ev("passkey_by_tag_lookup_resolved", { label: "Found" }),
            ev("action_failed", { filters: [where("action", "enter:by-tag")], label: "Failed" }),
          ],
          { breakdown: ["code"] },
        ),
      },
    ],
  },
  {
    name: "Signup funnel",
    description:
      "Every signup's steps, from the Create wallet screen to the confirmed tag (internal-docs/analytics/signup-funnel-events.md). They report whatever the analytics answer, carry no identifier, share one distinct_id and arrive hourly, dated to the hour, so panels count events per day, not people.",
    insights: [
      {
        name: "Signup steps by day",
        description:
          "Daily counts by step, each dated to its own hour, so later steps can exceed earlier ones. started: Create wallet screens and payment links' ticket offers. attempts: Create wallet clicks and ticket passkey requests; first_attempts the first of a page load. tags_drawn: first draws; shuffles: re-rolls. passkeys: successful passkey creations; accounts: those with a new passkey (mode = create).",
        query: hogql(
          `
select toStartOfDay(timestamp) as day,
  countIf(event = 'onboarding_started') as started,
  countIf(event = 'onboarding_create_attempted') as attempts,
  countIf(event = 'onboarding_create_attempted' and attempt = '1') as first_attempts,
  countIf(event = 'onboarding_tag_drawn' and shuffle is null) as tags_drawn,
  countIf(event = 'onboarding_tag_drawn' and shuffle is not null) as shuffles,
  countIf(event = 'passkey_ceremony') as passkeys,
  countIf(event = 'onboarding_account_created' and mode = 'create') as accounts,
  countIf(event = 'wallet_entered') as entered,
  countIf(event = 'registration_deposit_opened') as deposit_opened,
  countIf(event = 'registration_deposit_shown') as deposit_shown,
  countIf(event = 'registration_deposit_funded') as deposit_funded,
  countIf(event = 'registration_deposit_swept') as deposit_swept,
  countIf(event = 'onboarding_tag_claimed') as tags_confirmed
from (
  select distinct uuid, event, timestamp, properties.attempt as attempt, properties.shuffle as shuffle,
    properties.mode as mode
  from events
  where (event in ('onboarding_started', 'onboarding_create_attempted', 'onboarding_tag_drawn',
      'onboarding_account_created', 'wallet_entered', 'registration_deposit_opened',
      'registration_deposit_shown',
      'registration_deposit_funded', 'registration_deposit_swept', 'onboarding_tag_claimed')
    or (event = 'passkey_ceremony' and properties.platform = 'web-signup'
      and properties.ceremony = 'create' and properties.outcome = 'succeeded'))
    and {filters}
)
group by day order by day desc`,
          "-30d",
          { display: "table" },
        ),
      },
      {
        name: "Landings by source",
        description:
          "Create wallet screens shown and payment links that offered a ticket (entry = ticket), by traffic source: a known utm_source, an invite link, an X referrer, or direct.",
        query: trends([ev("onboarding_started", { label: "Create wallet screens" })], {
          breakdown: ["source"],
        }),
      },
      {
        name: "Tag choice at passkey",
        description:
          "Accounts made with a new passkey (mode = create), by how their tag was got when the passkey was made: random (drawn, kept or shuffled), paid (own pick), past_user (free own pick) or ticket. percent is each route's share. A tag changed after the passkey shows in Name sheet opens and routes.",
        query: hogql(
          `
select route, count() as accounts, round(100 * count() / sum(count()) over (), 1) as percent
from (
  select distinct uuid, properties.route as route
  from events
  where event = 'onboarding_account_created' and properties.mode = 'create'
    and properties.route is not null and {filters}
)
group by route order by accounts desc`,
          "-30d",
          { display: "table" },
        ),
      },
      {
        name: "Deposit addresses by route",
        description:
          "Registration deposit addresses shown, by how the tag was got: random (drawn), paid, invite or past_user. A registration this browser did not start reports no route.",
        query: trends([ev("registration_deposit_shown", { label: "Deposit addresses shown" })], {
          breakdown: ["route"],
        }),
      },
      {
        name: "Name sheet opens and routes",
        description:
          "Choose your name sheets opened, by the screen they opened from (activation, deposit or settings), and names chosen through it, by route (pay, invite or past_user).",
        query: trends(
          [
            ev("name_sheet_opened", { label: "Sheets opened" }),
            ev("name_route_chosen", { label: "Routes chosen" }),
          ],
          { breakdown: ["screen", "route"] },
        ),
      },
      {
        name: "Name sheet verdicts",
        description:
          "Availability verdicts the sheet showed, once per distinct name: available, taken or blocked.",
        query: trends([ev("onboarding_handle_checked", { label: "Name checks" })], {
          breakdown: ["status"],
        }),
      },
      {
        name: "Tag changes by day",
        description:
          "Daily counts, not people, of a registered user changing tag from Settings: opened, a route chosen in the sheet, Change tag confirmed, the funding batch mined, and the new tag registered. abandoned is every exit; Tag-change exits splits it. Rows are counted once by uuid.",
        query: hogql(
          `
select toStartOfDay(timestamp) as day,
  countIf(event = 'tag_change_opened') as opened,
  countIf(event = 'tag_change_route_chosen') as routes_chosen,
  countIf(event = 'tag_change_confirmed') as confirmed,
  countIf(event = 'tag_change_funded') as funded,
  countIf(event = 'tag_change_registered') as registered,
  countIf(event = 'tag_change_abandoned') as abandoned
from (
  select distinct uuid, event, timestamp
  from events
  where event in ('tag_change_opened', 'tag_change_route_chosen', 'tag_change_confirmed',
      'tag_change_funded', 'tag_change_registered', 'tag_change_abandoned')
    and {filters}
)
group by day order by day desc`,
          "-30d",
          { display: "table" },
        ),
      },
      {
        name: "Tag-change routes and confirmations",
        description:
          "Tag changes by the route chosen in the sheet (pay, invite or past_user), and confirmations by the balance's amount range and the speed picked.",
        query: trends(
          [
            ev("tag_change_route_chosen", { label: "Routes chosen" }),
            ev("tag_change_confirmed", { label: "Confirmed" }),
          ],
          { breakdown: ["route", "amount_bucket", "speed"] },
        ),
      },
      {
        name: "Tag-change exits",
        description:
          "Tag changes that stopped, by step (sheet, confirm, account or funding) and reason: cancelled by the user, a funding-guard refusal (balance_short, records_pending, savings_held, allowance_short), passkey_refused or failed.",
        query: trends([ev("tag_change_abandoned", { label: "Exits" })], {
          breakdown: ["step", "reason"],
        }),
      },
      {
        name: "Failed signup steps",
        description:
          "Signup steps that ended without their result, by step (draw, account, claim) and code. Passkey failures are on the Passkeys dashboard.",
        query: trends([ev("onboarding_failed", { label: "Failed steps" })], {
          breakdown: ["step", "code"],
        }),
      },
    ],
  },
  ACQUISITION,
  {
    name: "Registration deposit",
    formerNames: ["Registration deposit (deposit-to-skip)"],
    description:
      "The deposit that registers a new account's tag (internal-docs/analytics/dashboards.md §1b). Shown, funded, swept and lapsed are signup steps: every signup reports them once per registration, with no identifier and no address or amount, so they count events, not devices. Accepted terms and failed actions are usage events, sent only with consent.",
    insights: [
      {
        name: "Deposit intent at terms",
        description:
          "Accepted terms, by whether the user chose to pay the deposit (deposit_intent). Only signups that reach the terms step report (an invite, a returning visit or a ticket signup; a drawn tag skips it), and only with consent, which is asked after signup.",
        query: trends([ev("registration_terms_accepted", { label: "Terms accepted" })], {
          breakdown: ["deposit_intent"],
        }),
      },
      {
        name: "Deposit funding time",
        formerNames: ["Funding lap"],
        description:
          "Average time from the reservation's start to funded, and from funded to swept. Funded to swept is the relayer's delay.",
        query: trends([
          ev("registration_deposit_funded", {
            math: "avg",
            mathProperty: "duration_ms",
            label: "Reserved to funded, average ms",
          }),
          ev("registration_deposit_swept", {
            math: "avg",
            mathProperty: "duration_ms",
            label: "Funded to swept, average ms",
          }),
        ]),
      },
      {
        name: "Lapsed reservations",
        description:
          "Reservations that reached their deadline without funding, by the last step reached.",
        query: trends([ev("registration_lapsed", { label: "Lapsed reservations" })], {
          breakdown: ["phase"],
        }),
      },
      {
        name: "Registration failures",
        description:
          "Failed registration deposit actions by failure code, such as reservation_lapsed and deposit_below_minimum.",
        query: trends(
          [
            ev("action_failed", {
              label: "Failed actions",
              filters: [where("action", "registration_deposit")],
            }),
          ],
          { breakdown: ["code"] },
        ),
      },
    ],
  },
  {
    name: "Send",
    description:
      "Sending to a contact, paying a request and splitting a bill (internal-docs/analytics/dashboards.md §2). request_created and split_created come from the requester's device; open, pay and decline come from the payer's. Panels that combine them are ratios of counts, not funnels.",
    insights: [
      {
        name: "Contact-send funnel",
        description:
          "From picking a contact to submitting the send. Payments of a request are left out: they start at request_opened and skip steps 1 and 2.",
        query: funnel([
          ev("send_contact_selected", { label: "Contact selected" }),
          ev("send_amount_confirmed", { label: "Amount confirmed" }),
          ev("send_submitted", {
            label: "Send submitted",
            filters: [where("fulfills_request", false)],
          }),
        ]),
      },
      {
        name: "Send duration",
        description:
          "Time from confirming a send to it being mined, for all sends including request payments.",
        query: trends([
          ev("send_submitted", { math: "median", mathProperty: "duration_ms", label: "Median ms" }),
          ev("send_submitted", {
            math: "p90",
            mathProperty: "duration_ms",
            label: "90th percentile ms",
          }),
        ]),
      },
      {
        name: "Send count by amount range",
        formerNames: ["Send volume by bucket"],
        description:
          "Sends per day by amount range. This counts sends, not the funds sent: exact amounts never leave the device.",
        query: trends([ev("send_submitted", { label: "Sends" })], { breakdown: ["amount_bucket"] }),
      },
      {
        name: "Request creation",
        description:
          "Requests created, by source: a contact request, or a request link the first time it is copied, shared or shown full screen. This event comes from the requester's device, so a funnel cannot join it to payments.",
        query: trends([ev("request_created", { label: "Requests created" })], {
          breakdown: ["source"],
        }),
      },
      {
        name: "Pay-a-request funnel (payer side)",
        description:
          "On the payer's device, from opening a request to paying it, split into contact requests, request links and the standing pay page (pay_page, reached by scanning a payment code). An Ethereum payment carries route = ethereum.",
        query: funnel(
          [
            ev("request_opened", { label: "Request opened" }),
            ev("request_paid", { label: "Request paid" }),
          ],
          { breakdown: "source" },
        ),
      },
      {
        name: "Decline rate",
        description:
          "Share of answered contact requests that were declined, per week: declined / (paid + declined). Links and the pay page cannot be declined, so their payments are left out.",
        query: hogql(
          `
select toStartOfWeek(timestamp) as week,
  countIf(event = 'request_declined') as declined,
  countIf(event = 'request_paid' and properties.source = 'contact') as paid,
  round(declined / nullIf(declined + paid, 0), 3) as decline_rate
from events
where event in ('request_declined', 'request_paid') and {filters}
group by week order by week desc`,
          "-90d",
        ),
      },
      {
        name: "Created→paid rate",
        description:
          "Paid contact requests / created contact requests, per week. They come from different devices, so this is not matched per request. Links are left out: a code shown and scanned in person is paid without being handed out.",
        query: hogql(
          `
select toStartOfWeek(timestamp) as week,
  countIf(event = 'request_created' and properties.source = 'contact') as created,
  countIf(event = 'request_paid' and properties.source = 'contact') as paid,
  round(paid / nullIf(created, 0), 3) as created_to_paid
from events
where event in ('request_created', 'request_paid') and {filters}
group by week order by week desc`,
          "-90d",
        ),
      },
      {
        name: "Split bills",
        description:
          "Split bills per week: splits created on the requester's device, and their shares opened and paid on the payers'. They come from different devices, so these are counts, not a funnel. A payer with no account reports nothing.",
        query: trends(
          [
            ev("split_created", { label: "Splits created" }),
            ev("request_opened", { label: "Shares opened", filters: [where("split", true)] }),
            ev("request_paid", { label: "Shares paid", filters: [where("split", true)] }),
          ],
          { interval: "week", dateFrom: "-90d" },
        ),
      },
      {
        name: "Splits by number of payers",
        description:
          "Splits created per week, by how many payers each lists besides its requester. 5+ is five or more.",
        query: trends([ev("split_created", { label: "Splits created" })], {
          breakdown: ["shares"],
          interval: "week",
          dateFrom: "-90d",
        }),
      },
      {
        name: "Split share funnel (payer side)",
        description:
          "On the payer's device, from opening a split's share to paying it. contact is a share the payer was tagged in, opened in their wallet; link is a share opened from the split's link.",
        query: funnel(
          [
            ev("request_opened", { label: "Share opened", filters: [where("split", true)] }),
            ev("request_paid", { label: "Share paid", filters: [where("split", true)] }),
          ],
          { breakdown: "source" },
        ),
      },
      {
        name: "Send failures",
        description: "Failed contact sends and requests, by failure code.",
        query: trends(
          [
            ev("action_failed", {
              label: "Failed actions",
              filters: [where("action", "contact:send", "contact:request")],
            }),
          ],
          { breakdown: ["code"] },
        ),
      },
    ],
  },
  {
    name: "Withdraw",
    description: "Withdrawals to Ethereum (internal-docs/analytics/dashboards.md §3).",
    insights: [
      {
        name: "Withdraw funnel",
        description:
          "From opening a withdrawal to its finalization on Ethereum, by asset: main for dollars, eth for Ether from Investments. Rows with no asset come from older builds and are main. Savings moves and paylink claims are not withdrawals and send no ready or finalized step.",
        query: funnel(
          [
            ev("withdraw_opened", { label: "Withdraw opened" }),
            ev("withdraw_confirmed", { label: "Withdraw confirmed" }),
            ev("withdraw_submitted", { label: "Withdraw submitted" }),
            ev("withdraw_finalization_ready", { label: "Ready to finalize" }),
            ev("withdraw_finalized", { label: "Finalized" }),
          ],
          { breakdown: "asset" },
        ),
      },
      {
        name: "Time until ready to finalize",
        formerNames: ["Ready lag"],
        description:
          "Time from the start of a withdrawal, before its proof and submission, until the Ethereum side can be finalized. It is not measured from the L2 confirmation.",
        query: trends([
          ev("withdraw_finalization_ready", {
            math: "median",
            mathProperty: "since_confirm_ms",
            label: "Median ms",
          }),
          ev("withdraw_finalization_ready", {
            math: "p90",
            mathProperty: "since_confirm_ms",
            label: "90th percentile ms",
          }),
        ]),
      },
      {
        name: "L1 wait time",
        formerNames: ["L1 wait distribution"],
        description:
          "Time from ready to finalize until the withdrawal is finalized on Ethereum: daily median and 90th percentile.",
        query: trends([
          ev("withdraw_finalized", {
            math: "median",
            mathProperty: "l1_wait_ms",
            label: "Median ms",
          }),
          ev("withdraw_finalized", {
            math: "p90",
            mathProperty: "l1_wait_ms",
            label: "90th percentile ms",
          }),
        ]),
      },
      {
        name: "Self-finalize share",
        description:
          "Share of finalized withdrawals that the user finalized themselves, per week. Savings and paylink exits are left out.",
        query: hogql(
          `
select toStartOfWeek(timestamp) as week,
  countIf(event = 'withdrawal_self_finalized'
    and ifNull(properties.kind, 'withdraw') not in ('savings', 'paylink')) as self_finalized,
  countIf(event = 'withdraw_finalized') as finalized,
  round(self_finalized / nullIf(finalized, 0), 3) as self_finalize_share
from events
where event in ('withdrawal_self_finalized', 'withdraw_finalized') and {filters}
group by week order by week desc`,
          "-90d",
        ),
      },
      {
        name: "Withdraw failures",
        description: "Failed withdrawal submissions, by failure code.",
        query: trends(
          [
            ev("action_failed", {
              label: "Failed actions",
              filters: [where("action", "withdraw:submit")],
            }),
          ],
          { breakdown: ["code"] },
        ),
      },
      {
        name: "Swap exit outcome",
        description:
          "Stalled swaps, by flow (kind: withdraw, savings or paylink; unset on older builds) and how they ended: the user ran the swap (executed) or took the funds as DAI (recovered). reason unswappable means the swap can never fill; stuck means it still could.",
        query: trends(
          [
            ev("withdrawal_swap_executed", { label: "Swap executed" }),
            ev("withdrawal_swap_recovered", { label: "Taken as DAI" }),
          ],
          {
            breakdown: ["kind", "reason"],
          },
        ),
      },
      {
        name: "Swap exit failures",
        description:
          "Failed attempts to run a stalled swap or take the funds as DAI, by failure code.",
        query: trends(
          [
            ev("action_failed", {
              label: "Failed actions",
              filters: [where("action", "withdrawal:swap-execute", "withdrawal:swap-recover")],
            }),
          ],
          { breakdown: ["code"] },
        ),
      },
    ],
  },
  {
    name: "Deposit (SIPA)",
    description:
      "Deposits to a SIPA address (internal-docs/analytics/dashboards.md §4). The main funnel counts every plain deposit, wherever its address came from; registration deposits are on the Registration deposit dashboard. The resolve and publish events only time a derived address, used when the address pool is empty.",
    insights: [
      {
        name: "Deposit funnel",
        description:
          "From opening the deposit screen to the swept deposit, by the asset of the address shown: main for dollars, eth for Ether. Address shown is the address sheet showing it, after a coin is picked. Registration deposits are left out. An outside transfer counts as funded only while the deposit screen is open; swept counts every claimed deposit.",
        query: funnel(
          [
            ev("deposit_sheet_opened", {
              label: "Deposit sheet opened",
              filters: [whereNot("registration", true)],
            }),
            ev("deposit_address_shown", { label: "Address shown" }),
            ev("deposit_funded", {
              label: "Deposit funded",
              filters: [whereNot("registration", true)],
            }),
            ev("deposit_swept", {
              label: "Deposit swept",
              filters: [whereNot("registration", true)],
            }),
          ],
          { breakdown: "asset", breakdownStep: 1 },
        ),
      },
      {
        name: "Address source",
        formerNames: ["Address source — pool vs generate"],
        description:
          "Addresses shown, by address_source: a landed pool address (pool), one from a pool fill still proving (filling), or one derived because the pool was empty (derived). Older builds send pooled instead.",
        query: trends([ev("deposit_address_shown", { label: "Addresses shown" })], {
          breakdown: ["address_source"],
        }),
      },
      {
        name: "Address source — funding path",
        description:
          "Funded deposits, by how the funds arrived: a send from a connected wallet, or an outside transfer found by polling.",
        query: trends([ev("deposit_funded", { label: "Funded deposits" })], {
          breakdown: ["funding"],
        }),
      },
      {
        name: "Derive fallback",
        formerNames: ["Generate fallback"],
        description:
          "A coin picked when the pool had no address, so one is derived and published. Older builds also counted every screen open here.",
        query: funnel([
          ev("address_resolve_started", { label: "Resolve started" }),
          ev("address_resolve_succeeded", { label: "Address resolved" }),
          ev("address_published", { label: "Address published" }),
        ]),
      },
      {
        name: "Time before each resolve stage",
        formerNames: ["Resolve stage laps", "Resolve stage times"],
        description:
          "Average ms from the previous resolve stage to the start of each stage. Each value is time spent before the named stage, not in it. The first stage's value is the time since the resolve started.",
        query: trends(
          [
            ev("deposit_resolve_stage", {
              math: "avg",
              mathProperty: "prev_stage_ms",
              label: "Average ms",
            }),
          ],
          {
            breakdown: ["stage"],
          },
        ),
      },
      {
        name: "Publish latency",
        description: "Time to publish a generated address.",
        query: trends([
          ev("address_published", {
            math: "median",
            mathProperty: "duration_ms",
            label: "Median ms",
          }),
          ev("address_published", {
            math: "p90",
            mathProperty: "duration_ms",
            label: "90th percentile ms",
          }),
        ]),
      },
      {
        name: "Resolve/publish failures",
        description: "Failed resolves and publishes of a derived address.",
        query: trends([
          ev("address_resolve_failed", { label: "Resolve failed" }),
          ev("address_publish_failed", { label: "Publish failed" }),
        ]),
      },
      {
        name: "Recovered and self-swept deposits",
        formerNames: ["Recovery + self-sweep"],
        description:
          "Deposits the user recovered or swept themselves, by reason: registration is a manual sweep of a registration deposit, stuck is an ordinary deposit, unsweepable is one the relayer can never sweep, registration-quote is a refund of a registration deposit whose quote ran out, stranded is a deposit found by its address alone.",
        query: trends(
          [
            ev("deposit_recovered", { label: "Recovered" }),
            ev("deposit_self_swept", { label: "Self-swept" }),
          ],
          {
            breakdown: ["reason"],
          },
        ),
      },
    ],
  },
  {
    name: "Investments",
    description:
      "Investments, an investing asset's page, the coin picked in Add money, and Ether's deposits and withdrawals (internal-docs/analytics/dashboards.md §4b). Consenting devices only. The chain holds every Ether deposit and its amount.",
    insights: [
      {
        name: "Investments and asset page opens",
        description:
          "Devices a week that open Investments, and that open an investing asset's page, by asset. Investments opens show no asset.",
        query: trends(
          [
            ev("invest_opened", { math: "dau", label: "Investments opened" }),
            ev("invest_asset_opened", { math: "dau", label: "Asset page opened" }),
          ],
          { interval: "week", breakdown: ["asset"] },
        ),
      },
      {
        name: "Add money coin picks",
        description:
          "Coins picked in Add money, by coin. A coin the export does not list shows as other.",
        query: trends([ev("deposit_coin_picked", { label: "Coins picked" })], {
          breakdown: ["coin"],
        }),
      },
      {
        name: "Ether deposit funnel",
        description:
          "From the Ether address shown to the swept deposit. An outside transfer counts as funded only while the Ether sheet is open; swept counts every claimed Ether deposit.",
        query: funnel([
          ev("deposit_address_shown", { label: "Address shown", filters: [where("asset", "eth")] }),
          ev("deposit_funded", { label: "Deposit funded", filters: [where("asset", "eth")] }),
          ev("deposit_swept", { label: "Deposit swept", filters: [where("asset", "eth")] }),
        ]),
      },
      {
        name: "Ether withdraw funnel",
        description: "From opening an Ether withdrawal to its finalization on Ethereum.",
        query: funnel([
          ev("withdraw_opened", { label: "Withdraw opened", filters: [where("asset", "eth")] }),
          ev("withdraw_confirmed", {
            label: "Withdraw confirmed",
            filters: [where("asset", "eth")],
          }),
          ev("withdraw_submitted", {
            label: "Withdraw submitted",
            filters: [where("asset", "eth")],
          }),
          ev("withdraw_finalized", { label: "Finalized", filters: [where("asset", "eth")] }),
        ]),
      },
      {
        name: "Ether withdraw failures",
        description: "Failed Ether withdrawals, by failure code.",
        query: trends(
          [
            ev("action_failed", {
              label: "Failed actions",
              filters: [where("action", "invest:withdraw")],
            }),
          ],
          { breakdown: ["code"] },
        ),
      },
    ],
  },
  {
    name: "Paylink",
    description:
      "Data sources that are never joined (internal-docs/analytics/dashboards.md §5). The delayed panels read paylink_funnel: one event per link stage, about 24 hours late, under a hashed link id, dated to its UTC day and with no platform, so a Today or platform=web filter hides them. The device events are live. Both need analytics consent. Exact numbers are in the Postgres k=5 views.",
    insights: [
      {
        name: "Lifecycle funnel (delayed)",
        formerNames: ["Lifecycle funnel (degraded)"],
        description:
          "Per link, from opened to claimed (into an account or to Ethereum). Only browsers that agreed to analytics send a step, so a first-time visitor's open or a claim without consent is missing, not drop-off. About 24 hours late; times are rounded down to the UTC day, so the window is 30 days.",
        query: funnel(
          [
            ev("paylink_funnel", {
              label: "Link opened",
              filters: [where("stage", "link_opened")],
            }),
            ev("paylink_funnel", {
              label: "Link claimed",
              filters: [where("stage", "claimed")],
            }),
          ],
          { windowDays: 30 },
        ),
      },
      {
        name: "Paylinks created (delayed)",
        formerNames: ["Paylinks created (degraded)"],
        description:
          "Links created per UTC day, from creators who agreed to analytics. Each link counts once. About 24 hours late.",
        query: trends([paylinkStage("created", "Created links")]),
      },
      {
        name: "Claimed paylinks (delayed)",
        formerNames: ["Claimed paylinks (degraded)"],
        description:
          "Links claimed per UTC day, whether or not the open was seen. Each link counts once. Only browsers that agreed to analytics send the claim, so this is lower than the on-chain count. About 24 hours late.",
        query: trends([paylinkStage("claimed", "Claimed links")]),
      },
      {
        name: "Refunded links (delayed)",
        formerNames: ["Refunded links (degraded)"],
        description:
          "Links the creator took back per week, by cancelling in the refund window or reclaiming after expiry. Each link counts once per week. About 24 hours late.",
        query: trends([paylinkStage("refunded", "Refunded links")], {
          interval: "week",
          dateFrom: "-90d",
        }),
      },
      {
        name: "Time-to-claim buckets",
        description:
          "Claims by time from creation to claim (not from open), computed on the server to the hour. A claim whose creation was not seen has no bucket. out_of_order means the claim was dated before its creation.",
        query: trends(
          [ev("paylink_funnel", { label: "Claims", filters: [where("stage", "claimed")] })],
          { breakdown: ["time_to_claim"] },
        ),
      },
      {
        name: "Paylink create funnel",
        formerNames: ["Create per-step funnel"],
        description:
          "Live device events, from opening the create screen through the review sheet (amount and options entered) to the create click. It stops at the click because the created link exists only in paylink_funnel, which is never tied to a device.",
        query: funnel([
          ev("paylink_create_opened", { label: "Create opened" }),
          ev("paylink_create_amount_confirmed", { label: "Review opened" }),
          ev("paylink_create_submitted", { label: "Create clicked" }),
        ]),
      },
      {
        name: "Create clicks vs created links",
        description:
          "Weekly create clicks (a retry counts again) next to created links, from the two separate sources. These are separate event counts, not matched per link, so they do not measure how many create attempts succeeded. Created links for the latest days arrive 24 to 48 hours late.",
        query: trends(
          [
            ev("paylink_create_submitted", { label: "Create clicks" }),
            paylinkStage("created", "Created links"),
          ],
          { interval: "week", dateFrom: "-90d" },
        ),
      },
      {
        name: "Visitor route split",
        description:
          "What a visitor without an account chooses on a link with a cash-out voucher: receive in zk.money (account) or claim to Ethereum. ticket says whether the network offered to pay their registration; it is unset if that was not yet known. The visitor is not asked for consent, so only browsers that agreed earlier report.",
        query: trends([ev("paylink_visitor_chose", { label: "Visitor choices" })], {
          breakdown: ["choice", "ticket"],
        }),
      },
      {
        name: "Ticket signups paused",
        description:
          "Signups that started with a link's ticket but continued without it because tickets were paused. The link can still be claimed normally. Only browsers that agreed to analytics before signup report.",
        query: trends([ev("paylink_ticket_paused", { label: "Paused ticket signups" })], {
          interval: "week",
          dateFrom: "-90d",
        }),
      },
      {
        name: "Paylink failures",
        description:
          "Failed paylink actions, by action and failure code: create, claim, claim to Ethereum, reclaim, cancel and ticket settlement. A user canceling is not a failure (see Proving health).",
        query: trends(
          [
            ev("action_failed", {
              label: "Failed actions",
              filters: [where("action", ...PAYLINK_FAILURE_ACTIONS)],
            }),
          ],
          { breakdown: ["action", "code"] },
        ),
      },
    ],
  },
  {
    name: "Activation",
    description:
      "Whether a device reaches a deposit and a send, and how fast (internal-docs/analytics/dashboards.md §6). Per device, using the wallet's anonymous device id, from browsers that agreed to analytics; Wallet page loads also adds the signup screens, which report without consent. A new wallet is first seen at its first boot after consent, which is asked once onboarding ends; its signup is on the Signup funnel dashboard. First means first observed: events before consent or from another browser are not seen.",
    insights: [
      {
        name: "Wallet page loads (lower bound)",
        description:
          "Lower bound on wallet page loads per day: Create wallet screen loads, sent without consent (ticket offers left out), plus wallet boots from browsers that agreed to analytics. A visit without consent that skips the Create wallet screen sends nothing. Event counts, not people. Signup loads arrive hourly, and before 15 Oct they also needed consent.",
        query: trends(
          [
            ev("onboarding_started", {
              filters: [whereNot("entry", "ticket")],
              label: "Create wallet screen loads",
            }),
            ev("pxe_boot_completed", { label: "Consented wallet boots" }),
          ],
          { formula: "A + B" },
        ),
      },
      {
        name: "Wallet boot → deposit → send (30 days)",
        formerNames: ["Session funnel"],
        description:
          "Per device: a wallet boot, then a swept deposit, then a send, within 30 days. A send is a send to a contact or a request payment; a paylink or a withdrawal does not count. The steps can happen on different visits, so this is not a session. A new wallet's first boot comes before consent, so it is seen from a later boot.",
        query: funnel(
          [
            ev("pxe_boot_completed", { label: "Wallet booted" }),
            ev("deposit_swept", { label: "Deposit swept" }),
            ev("send_submitted", { label: "Sent funds" }),
          ],
          {
            windowDays: 30,
          },
        ),
      },
      {
        name: "First observed send share",
        formerNames: ["First-send share"],
        description:
          "Share of devices that booted in a week whose first observed send falls in that same week. The first send is looked up over all history; a send before consent or from another browser is not seen. Dashboard filters choose the boot weeks only.",
        query: hogql(
          `
select b.week as week,
  uniq(b.distinct_id) as active_devices,
  uniqIf(b.distinct_id, f.first_week = b.week) as first_senders,
  round(uniqIf(b.distinct_id, f.first_week = b.week) / nullIf(uniq(b.distinct_id), 0), 3) as first_send_share
from (
  select distinct toStartOfWeek(timestamp) as week, distinct_id
  from events
  where event = 'pxe_boot_completed' and {filters}
) b
left join (
  select distinct_id, toStartOfWeek(min(timestamp)) as first_week
  from events
  where event = 'send_submitted'
  group by distinct_id
) f on f.distinct_id = b.distinct_id
group by b.week
order by week desc`,
          "-90d",
        ),
      },
      {
        name: "Time to first observed funding",
        formerNames: ["Time-to-first-funding"],
        description:
          "Hours from a device's first observed wallet boot to its first observed funded deposit, and to its first observed swept deposit, by week of funding. First events are looked up over all history; dashboard filters choose which first fundings count. A device funded before its first observed boot is left out.",
        query: hogql(
          `
select toStartOfWeek(f.at) as week,
  count() as newly_funded_devices,
  round(median(toUnixTimestamp(f.at) - toUnixTimestamp(o.at)) / 3600, 1) as boot_to_funded_p50_hours,
  round(quantile(0.9)(toUnixTimestamp(f.at) - toUnixTimestamp(o.at)) / 3600, 1) as boot_to_funded_p90_hours,
  round(medianIf(toUnixTimestamp(s.at) - toUnixTimestamp(o.at), s.at >= o.at) / 3600, 1) as boot_to_swept_p50_hours,
  round(quantileIf(0.9)(toUnixTimestamp(s.at) - toUnixTimestamp(o.at), s.at >= o.at) / 3600, 1) as boot_to_swept_p90_hours
from (
  select distinct_id, min(timestamp) as at
  from events where event = 'deposit_funded' group by distinct_id
) f
join (
  select distinct_id, min(timestamp) as at
  from events where event = 'deposit_funded' and {filters} group by distinct_id
) r on r.distinct_id = f.distinct_id
join (
  select distinct_id, min(timestamp) as at
  from events where event = 'pxe_boot_completed' group by distinct_id
) o on o.distinct_id = f.distinct_id
left join (
  select distinct_id, min(timestamp) as at
  from events where event = 'deposit_swept' group by distinct_id
) s on s.distinct_id = f.distinct_id
where f.at >= o.at and r.at = f.at
group by week
order by week desc`,
          "-90d",
        ),
      },
      {
        name: "First observed swept deposit share",
        formerNames: ["First-receive approximation"],
        description:
          "Share of devices that booted in a week whose first observed swept deposit falls in that same week. It stands in for a first receive, which no event reports. The first deposit is looked up over all history; dashboard filters choose the boot weeks only.",
        query: hogql(
          `
select b.week as week,
  uniq(b.distinct_id) as active_devices,
  uniqIf(b.distinct_id, f.first_week = b.week) as first_receivers,
  round(uniqIf(b.distinct_id, f.first_week = b.week) / nullIf(uniq(b.distinct_id), 0), 3) as first_receive_share
from (
  select distinct toStartOfWeek(timestamp) as week, distinct_id
  from events
  where event = 'pxe_boot_completed' and {filters}
) b
left join (
  select distinct_id, toStartOfWeek(min(timestamp)) as first_week
  from events
  where event = 'deposit_swept'
  group by distinct_id
) f on f.distinct_id = b.distinct_id
group by b.week
order by week desc`,
          "-90d",
        ),
      },
    ],
  },
  {
    name: "Wallet geography",
    description:
      "Country and first-level region of consented wallet events (internal-docs/analytics/dashboards.md §8). The API adds them from the wallet's edge; campaign, marketing page, signup and delayed paylink streams carry none, and events before the rollout have none. unknown rows are events with no recorded country. Groups under 5 devices are hidden on screen only.",
    insights: [
      {
        name: "Active wallet devices by country",
        description:
          "Devices that booted the wallet (pxe_boot_completed) with analytics on in the range, by the country on that boot. A device seen in two countries, or before and after the country was recorded, counts in each. unknown: boots with no country. Countries under 5 devices are hidden.",
        query: hogql(
          `
select ifNull(properties.geo_country, 'unknown') as country,
  uniq(distinct_id) as active_devices
from events
where event = 'pxe_boot_completed' and {filters}
group by country
having active_devices >= 5 or country = 'unknown'
order by active_devices desc, country`,
          "-30d",
          { display: "table" },
        ),
      },
      {
        name: "Active wallet devices by region",
        description:
          "The same boots by first-level region (CC-RRR), for boots that carry one; a region is missing when the edge gave only a country. Regions under 5 devices are hidden on screen; the events keep them.",
        query: hogql(
          `
select properties.geo_country as country,
  properties.geo_region as region,
  uniq(distinct_id) as active_devices
from events
where event = 'pxe_boot_completed' and properties.geo_region is not null and {filters}
group by country, region
having active_devices >= 5
order by active_devices desc, region`,
          "-30d",
          { display: "table" },
        ),
      },
      {
        name: "Deposits and sends by country",
        formerNames: ["Entries, deposits and sends by country"],
        description:
          "Per country, devices with each event in the range, counted separately: deposit_swept and send_submitted, from web wallets and app installs that agreed to analytics. Not a funnel and not a conversion rate. A count under 5 devices is blank.",
        query: hogql(
          `
select country,
  if(swept >= 5 or country = 'unknown', swept, null) as swept_deposit_devices,
  if(sending >= 5 or country = 'unknown', sending, null) as sending_devices
from (
  select ifNull(properties.geo_country, 'unknown') as country,
    uniqIf(distinct_id, event = 'deposit_swept') as swept,
    uniqIf(distinct_id, event = 'send_submitted') as sending
  from events
  where event in ('deposit_swept', 'send_submitted') and {filters}
  group by country
  having greatest(swept, sending) >= 5 or country = 'unknown'
)
order by swept_deposit_devices desc, country`,
          "-30d",
          { display: "table" },
        ),
      },
      {
        name: "Wallet events with a country, weekly",
        description:
          "Share of the web wallet's events (platform web) that carry a country, per week. Events before the rollout, events whose edge gave no country and passkey results without an analytics id have none, so read the other panels as covering this share.",
        query: hogql(
          `
select toStartOfWeek(timestamp) as week,
  count() as wallet_events,
  countIf(properties.geo_country is not null) as with_country,
  round(countIf(properties.geo_country is not null) / nullIf(count(), 0), 3) as country_share
from events
where properties.platform = 'web' and {filters}
group by week
order by week`,
          "-90d",
          { display: "line", x: "week", y: ["country_share"], percent: true },
        ),
      },
    ],
  },
  {
    name: "Health",
    formerNames: ["Cross-cutting"],
    description:
      "Health panels for every flow (internal-docs/analytics/dashboards.md, Health). Pin them to the flow dashboards.",
    insights: [
      {
        name: "Proving health",
        description:
          "Events for proofs cancelled, proofs abandoned by leaving the page before they move to the background, leave-page prompts during a proof, and retry clicks, by flow and stage. One operation can send several. Successful operations are not shown; tx_timing with status ok counts them. stage is approximate and can include signing.",
        query: trends(
          [
            ev("proving_cancelled", { label: "Cancelled" }),
            ev("proving_abandoned", { label: "Abandoned" }),
            ev("proving_leave_prompted", { label: "Leave prompt shown" }),
            ev("retry_clicked", { label: "Retry clicked" }),
          ],
          {
            breakdown: ["flow", "stage"],
          },
        ),
      },
      {
        name: "Tx phase durations",
        description: "Median time of each transaction phase, by flow.",
        query: trends(
          [
            ev("tx_timing", { math: "median", mathProperty: "sync_ms", label: "Sync, median ms" }),
            ev("tx_timing", {
              math: "median",
              mathProperty: "simulation_ms",
              label: "Simulation, median ms",
            }),
            ev("tx_timing", {
              math: "median",
              mathProperty: "enclave_ms",
              label: "Enclave, median ms",
            }),
            ev("tx_timing", {
              math: "median",
              mathProperty: "user_witgen_ms",
              label: "User witness generation, median ms",
            }),
            ev("tx_timing", {
              math: "median",
              mathProperty: "kernel_witgen_ms",
              label: "Kernel witness generation, median ms",
            }),
            ev("tx_timing", {
              math: "median",
              mathProperty: "proving_ms",
              label: "Proving, median ms",
            }),
          ],
          { breakdown: ["flow"] },
        ),
      },
      {
        name: "Failures by code",
        formerNames: ["Error rate by FailureCode"],
        description:
          "All failed actions per day, by failure code. A repeated failure counts again, and attempts are not counted, so this is not a failure rate.",
        query: trends([ev("action_failed", { label: "Failed actions" })], { breakdown: ["code"] }),
      },
      {
        name: "Screening blocks",
        description: "Actions blocked by screening, by flow.",
        query: trends([ev("screening_blocked", { label: "Blocked actions" })], {
          breakdown: ["flow"],
        }),
      },
      {
        name: "Repeat use",
        formerNames: ["Retention / repeat use"],
        description:
          "Recurring retention from day 0 to day 30: a device joins the cohort of each day it booted the wallet (pxe_boot_completed is sent on every boot) and returns on each later day it boots again. This is not retention from signup. Only browsers that agreed to analytics.",
        query: retention("pxe_boot_completed"),
      },
      {
        name: "Wallet events by viewport",
        formerNames: ["Viewport split"],
        description:
          "Wallet events per day by screen size bucket (sm, md, lg); only wallet events carry one. These are event counts: an active device counts many times, so this is not the share of devices.",
        query: trends(
          [ev(null, { label: "Wallet events", filters: [where("viewport", "sm", "md", "lg")] })],
          { breakdown: ["viewport"] },
        ),
      },
      {
        name: "PXE boot health",
        description: "Wallet boots completed vs failed.",
        query: trends([
          ev("pxe_boot_completed", { label: "Boot completed" }),
          ev("pxe_boot_failed", { label: "Boot failed" }),
        ]),
      },
      {
        name: "Boot identity checks",
        description:
          "Boots where L1 gave no identity and the default node was taken at its word, and boots refused because the config profile's rollup version disagrees with the pinned one.",
        query: trends([
          ev("node_identity_unverified", { label: "L1 gave no identity" }),
          ev("profile_rollup_skew", { label: "Profile rollup skew" }),
        ]),
      },
    ],
  },
  {
    name: "Campaign — waitlist funnel",
    description:
      "Retired: the launch campaign has closed, so these panels show its history and receive no new events. Browser events from the launch campaign site. They carry no identifier and share one distinct_id, so panels count events, not people or per-person paths; a reload counts again. Wallet outcomes are on the Onboarding and Registration deposit dashboards, from browsers with analytics consent only.",
    insights: [
      {
        name: "Waitlist funnel",
        description:
          "Daily counts, not people. An attempt is a Continue or Try again click; first_attempts is the first of a page load. attempt_success = reserved / attempts, device-check losses included. ceremony_success = reserved / ceremonies: 70% or more is healthy; under 50%, check Reserve failures. Both are same-day ratios; a reserve-only retry reserves without a ceremony, so ceremony_success can exceed 100%.",
        query: hogql(
          `
select toStartOfDay(timestamp) as day,
  countIf(event = 'campaign_landing_view') as landing,
  countIf(event = 'campaign_name_checked') as name_checked,
  countIf(event = 'campaign_reserve_attempted') as attempts,
  countIf(event = 'campaign_reserve_attempted' and properties.attempt = '1') as first_attempts,
  countIf(event = 'campaign_reserve_started') as ceremonies,
  countIf(event = 'campaign_reserved') as reserved,
  round(reserved / nullIf(attempts, 0), 3) as attempt_success,
  round(reserved / nullIf(ceremonies, 0), 3) as ceremony_success
from events
where event in ('campaign_landing_view', 'campaign_name_checked', 'campaign_reserve_attempted',
    'campaign_reserve_started', 'campaign_reserved')
  and {filters}
group by day order by day desc`,
          "-30d",
          { display: "table" },
        ),
      },
      {
        name: "Landing views by channel",
        description: "Landing page views by source and by page (landing or invite).",
        query: trends([ev("campaign_landing_view", { label: "Landing views" })], {
          breakdown: ["source", "page"],
        }),
      },
      {
        name: "Reserve failures",
        description:
          "How attempts end without a reservation: taken, blocked, passkey_cancelled, passkey_refused, passkey_phone_unreachable (device check), preflight_cancelled, retry. completion_failed comes after a reservation, so it is not an attempt outcome. Before attempts were counted, retry also included passkey refusals and completion failures.",
        query: trends([ev("campaign_reserve_failed", { label: "Reserve failures" })], {
          breakdown: ["code"],
        }),
      },
      {
        name: "Name-check verdicts",
        description: "Name checks by result, such as how often a name is already taken or blocked.",
        query: trends([ev("campaign_name_checked", { label: "Name checks" })], {
          breakdown: ["status"],
        }),
      },
      {
        name: "Fee quote at reservation",
        formerNames: ["Free-window share", "Reservations by fee-waiver status"],
        description:
          "Reservations per day by fee_waived: the fee quote when the tag was reserved, before a tag can be earned. It does not say whether the person later earned the tag or paid: see Tags earned by route and Claim hand-offs by route. An earned tag still needs the activation deposit.",
        query: trends([ev("campaign_reserved", { label: "Reservations" })], {
          breakdown: ["fee_waived"],
        }),
      },
      {
        name: "Tag screens seen",
        description:
          "Page loads of each screen after a reservation, once per load. Tag Reserved is the hold; Verified follows a past-user proof; Tag Claimed follows credited referrals; Granted is an operator grant. A returning visitor counts again.",
        query: trends([
          ev("campaign_queue_viewed", { label: "Tag Reserved" }),
          ev("campaign_verified_seen", { label: "Verified (past user)" }),
          ev("campaign_tag_claimed_seen", { label: "Tag Claimed (referrals)" }),
          ev("campaign_granted_seen", { label: "Granted (operator)" }),
        ]),
      },
      {
        name: "Claim hand-offs by screen",
        description:
          "Clicks that send a reserved tag to the wallet's claim wizard, per screen. Each click counts. The legacy series is the Granted Launch app click sent by builds before the hand-off event. For wallet entries, compare with the wallet's Wallet entries by source panel (entry=campaign, consenting signups only); the two are not joined.",
        query: trends([
          handoffClicks("tag_reserved", "Buy your tag (Tag Reserved)"),
          handoffClicks("verified", "Open wallet (Verified)"),
          handoffClicks("tag_claimed", "Open wallet (Tag Claimed)"),
          handoffClicks("granted", "Launch app (Granted)"),
          ev("campaign_launch_app_clicked", { label: "Launch app (Granted, legacy event)" }),
        ]),
      },
      {
        name: "Claim hand-offs by route",
        description:
          "Claim hand-off clicks by the route they carry: earned_tag (fee waived) or standard (tag bought with the deposit). This is intent at the click, not payment; both routes owe the activation deposit. Deposits are on the Registration deposit dashboard, from browsers with analytics consent only.",
        query: trends(
          [
            ev("campaign_wallet_handoff", {
              filters: [where("account", "new")],
              label: "Claim hand-offs",
            }),
          ],
          { breakdown: ["kind"] },
        ),
      },
      {
        name: "Sign-ins and automatic departures",
        description:
          "Existing accounts sent to the wallet: Sign in clicks, by screen, and automatic departures when the user's tag is already registered, which nobody clicked. Neither is a signup.",
        query: trends(
          [
            ev("campaign_wallet_handoff", {
              filters: [where("account", "existing"), where("trigger", "click")],
              label: "Sign in clicks",
            }),
            ev("campaign_wallet_handoff", {
              filters: [where("trigger", "auto")],
              label: "Automatic (tag registered)",
            }),
          ],
          { breakdown: ["screen"] },
        ),
      },
      {
        name: "Hand-off health",
        description:
          "Day counts of three separate stages, never joined: claim departures by transport (not_reported: builds before it); wallet page loads by receipt; adopted campaign accounts by key source. Wallet rows are anonymous, pre-consent and dated to their hour. None is a signup; a silent hand-off sends no passkey_ceremony success. Signups: wallet_entered, entry=campaign.",
        query: hogql(
          `
select toStartOfDay(timestamp) as day,
  countIf(event = 'campaign_wallet_handoff' and (properties.account = 'new' or properties.trigger = 'auto')) as claim_departures,
  countIf(event = 'campaign_wallet_handoff' and properties.transport = 'sealed') as sealed,
  countIf(event = 'campaign_wallet_handoff' and properties.transport = 'plain' and properties.plain_reason != 'sign_in') as plain,
  countIf(event = 'campaign_wallet_handoff' and (properties.account = 'new' or properties.trigger = 'auto') and properties.transport is null) as not_reported,
  countIf(event = 'handoff_received' and properties.receipt = 'accepted') as received_sealed,
  countIf(event = 'handoff_received' and properties.receipt = 'rejected') as rejected,
  countIf(event = 'handoff_received' and properties.receipt = 'plain') as arrived_plain,
  countIf(event = 'handoff_adopted' and properties.key_source = 'handoff') as key_from_handoff,
  countIf(event = 'handoff_adopted' and properties.key_source = 'cache') as key_from_cache,
  countIf(event = 'handoff_adopted' and properties.key_source = 'ceremony') as key_from_ceremony,
  countIf(event = 'handoff_adopted' and properties.material = 'accepted' and properties.key_source != 'handoff') as accepted_unused
from events
where event in ('campaign_wallet_handoff', 'handoff_received', 'handoff_adopted')
  and {filters}
group by day order by day desc`,
          "-30d",
          { display: "table" },
        ),
      },
      {
        name: "Plain hand-off reasons",
        description:
          "Departures whose link carries no sealed material, by reason. sign_in and no_material are by design (a sign-in link, or a page load that made no passkey); the others are fallbacks the wallet covers with a passkey prompt.",
        query: trends(
          [
            ev("campaign_wallet_handoff", {
              filters: [where("transport", "plain")],
              label: "Plain hand-offs",
            }),
          ],
          { breakdown: ["plain_reason"] },
        ),
      },
      {
        name: "Hand-off receipt rejections",
        description:
          "Wallet page loads that refused a sealed hand-off, by reason; each falls back to a passkey prompt. Anonymous and pre-consent, dated to the hour it arrived in.",
        query: trends(
          [
            ev("handoff_received", {
              filters: [where("receipt", "rejected")],
              label: "Rejected hand-offs",
            }),
          ],
          { breakdown: ["rejection"] },
        ),
      },
      {
        name: "Tag switches by screen",
        description:
          "Pick a different tag clicks, by screen: the user signs out to start over. An intentional restart, neither a departure to the wallet nor a failure. Screen and attempt counters still count per page load, so a switch never makes a second first attempt.",
        query: trends([ev("campaign_tag_switch_clicked", { label: "Tag switches" })], {
          breakdown: ["screen"],
        }),
      },
      {
        name: "Reminder email clicks",
        description:
          "Opens of the reminder emails' claim link per day. Reopening the email counts again; a reload does not. Clicks, not people (pings share one id). No delivery count exists, so no click-through rate.",
        query: trends([ev("campaign_reminder_clicked", { label: "Reminder email clicks" })]),
      },
      {
        name: "In-app browser card shown",
        description:
          "The open-this-in-your-browser card in an app's built-in browser, once per page load per moment: up_front (before any passkey request) or after_miss (a browser the rule did not catch failed; Android only, real Chrome included). An iPhone browser the rule misses sends nothing. after_override rows come from old pages that offered a way to try in the app.",
        query: trends([ev("campaign_in_app_shown", { label: "Cards shown" })], {
          breakdown: ["when"],
        }),
      },
      {
        name: "In-app browser card taps",
        description:
          "Taps on the card's controls: Open in browser, Copy link, or the Play Store link (update_link, on the card with the update line). Taps, not departures: a tap may not leave the app and may repeat, and leaving through the app's own menu sends nothing, so taps over cards shown is neither a floor nor a ceiling on people who left. try_anyway rows come from old pages that offered a way to try in the app.",
        query: trends([ev("campaign_in_app_exit", { label: "Card taps" })], {
          breakdown: ["control"],
        }),
      },
      {
        name: "In-app browser escapes",
        description:
          "Counts, not people. Marked landing view: a load from the card's link outside a detected app browser; marked reservation: a tag reserved on one. Filter in_app for one app. Landing views/cards ≈ got out, reservations/landing views ≈ reserved (can pass 100%); neither is a floor nor a ceiling. A when, via, source or page filter empties series lacking it.",
        query: trends([
          ev("campaign_in_app_shown", {
            filters: [where("when", "up_front")],
            label: "Cards before any request",
          }),
          ev("campaign_landing_view", {
            filters: [where("via", "in_app_card")],
            label: "Marked landing views",
          }),
          ev("campaign_reserved", {
            filters: [where("via", "in_app_card")],
            label: "Marked reservations",
          }),
        ]),
      },
      {
        name: "Laptop help cards shown",
        description:
          "The help card after a laptop's passkey sheet closed with nothing saved, by request time: under_10s or 10s_plus. One per close, so a visitor who closes twice counts twice. sheet_route is the route chosen in the app (phone_qr or security_key), not proof a QR code appeared. Filter os for one system.",
        query: trends([ev("campaign_phone_help_shown", { label: "Cards shown" })], {
          breakdown: ["sheet_open"],
        }),
      },
      {
        name: "Laptop help card taps",
        description:
          "Taps on the laptop help card: try_again, phone_link (Sign up on your phone instead), security_key, and copy_link on the phone-link panel. Taps, not outcomes: a retry can close again, and a copied link may never be opened.",
        query: trends([ev("campaign_phone_help_exit", { label: "Card taps" })], {
          breakdown: ["control"],
        }),
      },
      {
        name: "Why laptop sheets close",
        description:
          "Answers to the help card's optional What happened?, at most one per page load; skipping sends nothing. Only some visitors answer, so read shares, not totals, and compare os windows with macos. windows_hello is offered on Windows only.",
        query: trends([ev("campaign_phone_help_answer", { label: "Answers" })], {
          breakdown: ["close_answer"],
        }),
      },
      {
        name: "Phone link arrivals",
        description:
          "Counts, not people. A phone's page load from the laptop help card's link, and tags reserved on it. In an app's browser no tag can be reserved, and an escape from that browser is marked in_app_card. These landing views are extra loads, not new visitors. A source or page filter empties the reservations.",
        query: trends([
          ev("campaign_landing_view", {
            filters: [where("via", "phone_link")],
            label: "Phone link landing views",
          }),
          ev("campaign_reserved", {
            filters: [where("via", "phone_link")],
            label: "Phone link reservations",
          }),
        ]),
      },
    ],
  },
  {
    name: "Campaign — queue mechanics",
    description:
      "Retired: the launch campaign has closed, so these panels show its history and receive no new events. Daily facts copied from the campaign database. They are dated to the day, share one distinct_id and have a fixed set of properties, so they show counts, not people. Ask per-user questions in Postgres. Facts carry no platform, so a platform filter hides them. Earned tags, paid entries and operator grants are separate routes.",
    insights: [
      {
        name: "Daily campaign signups by source",
        formerNames: ["Signups/day vs targets"],
        description:
          "Campaign accounts created per UTC day, by source. An account is created before the tag is reserved, so it is not a completed wallet signup. The campaign targets are running totals; compare them with Campaign signups, running total.",
        query: trends([ev("campaign_signup", { label: "Signups" })], {
          breakdown: ["source"],
          dateFrom: "-60d",
        }),
      },
      {
        name: "Campaign signups, running total",
        description:
          "All campaign accounts created to date, as a running total. A dashboard date filter restarts the total at its first day. The chart does not plot the 7,804 floor or the campaign-end target of about 20,000. Compare the total with them by hand. Review if the total stays under the floor for 3 days in a row.",
        query: trends([ev("campaign_signup", { label: "Signups, running total" })], {
          dateFrom: "all",
          cumulative: true,
        }),
      },
      {
        name: "Signups by referral status",
        formerNames: ["Referred share"],
        description:
          "Campaign accounts created per UTC day, split by whether they came from an invite (referred) or not. These are counts; no share is calculated.",
        query: trends([ev("campaign_signup", { label: "Signups" })], {
          breakdown: ["referred"],
          dateFrom: "-60d",
        }),
      },
      {
        name: "Invite visits and signups by day",
        formerNames: ["Referral conversion"],
        description:
          "Invite link visits (requests, not people) and the invited signups credited to them, per UTC day, with signups_per_visit. Each event is dated to its own day, so this is not the conversion of a group of visitors, and it can exceed 100%. Neither fact carries a property, so a property filter empties the panel.",
        query: hogql(
          `
select toStartOfDay(timestamp) as day,
  countIf(event = 'campaign_invite_visited') as visited,
  countIf(event = 'campaign_invite_converted') as converted,
  round(converted / nullIf(visited, 0), 3) as signups_per_visit
from (
  select distinct uuid, event, timestamp
  from events
  where event in ('campaign_invite_visited', 'campaign_invite_converted') and {filters}
)
group by day order by day desc`,
          "-60d",
          { display: "table" },
        ),
      },
      {
        name: "Referral credit",
        description:
          "Invited signups and the credits they became: a credit is the invited friend's first reservation. Credits earn the inviter's tag at the free-tag threshold (Tags earned by route). A credit is dated later than its signup, so compare running totals, not single days.",
        query: hogql(
          `
select toStartOfDay(timestamp) as day,
  countIf(event = 'campaign_invite_converted') as signed_up,
  countIf(event = 'campaign_invite_reserved') as credited
from (
  select distinct uuid, event, timestamp
  from events
  where event in ('campaign_invite_converted', 'campaign_invite_reserved') and {filters}
)
group by day order by day desc`,
          "-60d",
          { display: "table" },
        ),
      },
      {
        name: "Referred signup ratio, weekly",
        formerNames: ["K-factor"],
        description:
          "Invited signups divided by all signups in the same week. It does not measure how many new signups each signup brings in, so it is not a K-factor. Both series are campaign_signup, so a source filter applies to both. The per-inviter query is in the companion doc.",
        query: trends(
          [
            ev("campaign_signup", { filters: [where("referred", true)], label: "Invited signups" }),
            ev("campaign_signup", { label: "All signups" }),
          ],
          { interval: "week", dateFrom: "-90d", formula: "A / B" },
        ),
      },
      {
        name: "Tags earned by route",
        description:
          "Tags earned, by the day the campaign first saw each one: zkmoney = past-user proof, invites = credited referrals reached the free-tag threshold. Tags earned before this was recorded are backfilled from the claim and referral rows. The activation deposit is still owed.",
        query: trends([ev("campaign_tag_earned", { label: "Tags earned" })], {
          breakdown: ["camp"],
          dateFrom: "-60d",
        }),
      },
      {
        name: "Operator grants by lane",
        formerNames: ["Admits by lane"],
        description:
          "Access an operator granted, by lane: grant = an operator batch, queue = a promotion from the front of the queue. Earned tags and paid entries never write a grant. Grants made before lanes were recorded have no lane.",
        query: trends([ev("campaign_access_granted", { label: "Operator grants" })], {
          breakdown: ["lane"],
          dateFrom: "-60d",
        }),
      },
      {
        name: "Verification split",
        description:
          "Eligibility claims by category (past-zk-user or aztec-sale) and by whether a reward was given. Counting users in both needs the per-user Postgres query. The campaign offers only the past-user proof now; aztec-sale claims are historical.",
        query: trends([ev("campaign_eligibility_claimed", { label: "Eligibility claims" })], {
          breakdown: ["category", "awarded"],
          dateFrom: "-60d",
        }),
      },
      {
        name: "Reward mix",
        description:
          "Rewards given, by type. share-tag-on-x is reported by the user's browser and is not verified.",
        query: trends([ev("campaign_reward_awarded", { label: "Rewards" })], {
          breakdown: ["type"],
          dateFrom: "-60d",
        }),
      },
      {
        name: "Push deliveries and clicks by day",
        formerNames: ["Push funnel"],
        description:
          "Push notifications delivered and clicked per UTC day. A delivery is dated to its delivery and a click to its click, so clicks_per_delivery is not a per-broadcast click rate and can exceed 100%. The browser reports delivery, so a missing delivery is unknown, not failed.",
        query: hogql(
          `
select toStartOfDay(timestamp) as day,
  countIf(event = 'campaign_push_delivered') as delivered,
  countIf(event = 'campaign_push_clicked') as clicked,
  round(clicked / nullIf(delivered, 0), 3) as clicks_per_delivery
from (
  select distinct uuid, event, timestamp
  from events
  where event in ('campaign_push_delivered', 'campaign_push_clicked') and {filters}
)
group by day order by day desc`,
          "-60d",
          { display: "table" },
        ),
      },
      {
        name: "Entry routes per day",
        description:
          "Reservations beside the routes that follow, by date: tags earned by past-user proof and by referrals, claim hand-off clicks on the standard and earned routes, and operator grants. Two unjoined streams: counts by day, never a per-person conversion. A property filter hides the stream that lacks the property.",
        query: hogql(
          `
select toStartOfDay(timestamp) as day,
  countIf(event = 'campaign_reserved') as reserved,
  countIf(event = 'campaign_tag_earned' and camp = 'zkmoney') as earned_past_user,
  countIf(event = 'campaign_tag_earned' and camp = 'invites') as earned_referral,
  countIf(event = 'campaign_wallet_handoff' and account = 'new' and kind = 'standard') as standard_handoffs,
  countIf(event = 'campaign_wallet_handoff' and account = 'new' and kind = 'earned_tag') as earned_handoffs,
  countIf(event = 'campaign_access_granted') as operator_grants
from (
  select distinct uuid, event, timestamp, properties.camp as camp,
    properties.account as account, properties.kind as kind
  from events
  where event in ('campaign_reserved', 'campaign_tag_earned', 'campaign_wallet_handoff',
      'campaign_access_granted')
    and {filters}
)
group by day order by day desc`,
          "-60d",
          { display: "table" },
        ),
      },
    ],
  },
  {
    name: "Passkeys",
    description:
      "Passkey results (passkey_ceremony; internal-docs/analytics/dashboards.md §7). Counts are attempts, not people. Filter platform to split the three sources: campaign-web (the campaign) and web-signup (wallet signup) carry no identifier, report whatever the user answered about analytics and arrive hourly, dated to the hour; web (other wallet actions) reports live, only with consent, under a per-browser id. Rate panels hide groups under 5 events.",
    insights: [
      {
        name: "Passkey attempts",
        formerNames: ["Passkey attempts, last 7 days"],
        description:
          "Headline. Actions that showed at least one passkey request, from the campaign and the wallet. Default: last 7 days; follows the dashboard date range.",
        query: hogql(
          `
select count() as attempts
from events
where event = 'passkey_ceremony' and properties.prompts in ('1', '2+') and {filters}`,
          "-7d",
          { display: "number", column: "attempts" },
        ),
      },
      {
        name: "Passkey success rate",
        formerNames: ["Passkey success rate, last 7 days"],
        description:
          "Headline. Succeeded / actions that showed a passkey request, leaving out abandoned ones (the page closed mid-action). Hidden under 5 actions. A cancel with reason prompt_closed can be a dismissal, a timeout or no matching passkey. Default: last 7 days; follows the dashboard date range.",
        query: hogql(
          `
select success_rate
from (
  select countIf(properties.outcome = 'succeeded') as succeeded,
    count() as attempts,
    round(succeeded / nullIf(attempts, 0), 3) as success_rate
  from events
  where event = 'passkey_ceremony' and properties.prompts in ('1', '2+')
    and properties.outcome != 'abandoned' and {filters}
)
where attempts >= 5`,
          "-7d",
          { display: "number", column: "success_rate", percent: true },
        ),
      },
      {
        name: "First passkey attempt success",
        formerNames: ["First passkey attempt success, last 7 days"],
        description:
          "Headline and launch loss. Success share of the first action in a page load that showed a passkey request (attempt = 1); a reload starts again from 1. Abandoned first attempts count in the denominator, unlike Passkey success rate. Hidden under 5 first attempts. Default: last 7 days; follows the dashboard date range.",
        query: hogql(
          `
select success_rate
from (
  select countIf(properties.outcome = 'succeeded') as succeeded,
    count() as first_attempts,
    round(succeeded / nullIf(first_attempts, 0), 3) as success_rate
  from events
  where event = 'passkey_ceremony' and properties.attempt = '1' and {filters}
)
where first_attempts >= 5`,
          "-7d",
          { display: "number", column: "success_rate", percent: true },
        ),
      },
      {
        name: "Credentials created",
        formerNames: ["Credentials created, last 7 days"],
        description:
          "Headline. Actions where a passkey was created (credential_created = yes), whatever the final outcome, from the campaign and the wallet. Creations during signup report without a consent answer; other wallet creations report only from browsers that agreed to analytics. Default: last 7 days; follows the dashboard date range.",
        query: hogql(
          `
select count() as credentials_created
from events
where event = 'passkey_ceremony' and properties.credential_created = 'yes' and {filters}`,
          "-7d",
          { display: "number", column: "credentials_created" },
        ),
      },
      {
        name: "Campaign creation share by provider, weekly",
        description:
          "Provider policy. Weekly share of passkeys created on the campaign (credential_created = yes, any outcome) by provider: the top four, other (the remaining named providers), not_reported and unknown. not_reported is an all-zero AAGUID, which names no provider, so any reading of it is a guess. Weeks under 5 creations are hidden; the complete table covers both fronts.",
        query: creationShareWeekly("campaign-web"),
      },
      {
        name: "Wallet signup creation share by provider, weekly",
        description:
          "Provider policy. Weekly share of passkeys created in wallet signup (credential_created = yes) by provider: the wallet's own top four, other (the remaining named providers), not_reported and unknown. These rows carry no identifier and are dated to the hour, so this counts creations, not people or sessions. Weeks under 5 creations are hidden; the complete table covers both fronts.",
        query: creationShareWeekly("web-signup"),
      },
      {
        name: "Creation share by provider, complete",
        description:
          "Provider policy. Every provider's creations per week and front (platform), including not_reported and unknown. Share is within one week and one front, so one front's volume never changes another's share. A front's week under 5 creations is hidden; other fronts' rows for that week stay.",
        query: hogql(
          `
select week, front, provider, creations, week_front_creations,
  round(creations / nullIf(week_front_creations, 0), 3) as share
from (
  select week, front, provider, creations,
    sum(creations) over (partition by week, front) as week_front_creations
  from (
    select toStartOfWeek(timestamp) as week, properties.platform as front,
      properties.provider as provider, count() as creations
    from events
    where event = 'passkey_ceremony' and properties.ceremony = 'create'
      and properties.credential_created = 'yes' and {filters}
    group by week, front, provider
  )
)
where week_front_creations >= 5
order by week desc, front, creations desc`,
          "-90d",
          { display: "table" },
        ),
      },
      {
        name: "iOS passkey results by version",
        description:
          "Diagnosis. Passkey actions on iOS by version (os_major.os_minor), touch points (more than 1 behind a Mac user agent is an iPad or an iPhone asking for the desktop site), outcome, reason, provider and PRF shape: which salts were asked for, and whether each returned. Groups under 5 actions are hidden. Rows from builds before these props show them empty. Default: last 30 days.",
        query: hogql(
          `
select properties.os_major as os_major, properties.os_minor as os_minor,
  properties.max_touch_points as touch_points, properties.outcome as outcome,
  properties.reason as reason, properties.provider as provider,
  properties.prf_requested as prf_requested, properties.prf_first as prf_first,
  properties.prf_second as prf_second, count() as actions
from events
where event = 'passkey_ceremony' and properties.os = 'ios' and {filters}
group by os_major, os_minor, touch_points, outcome, reason, provider, prf_requested, prf_first, prf_second
having actions >= 5
order by os_major desc, os_minor desc, actions desc`,
          "-30d",
          { display: "table" },
        ),
      },
      {
        name: "Refusals by reason and provider",
        description:
          "Provider policy. Refused passkey actions by reason (rows) and provider (columns), campaign and wallet. Provider is only known on creation, so sign-in, unlock and approval refusals count as unknown.",
        query: hogql(
          `
select properties.reason as reason,
  count() as refusals,
  countIf(properties.provider = 'icloud_keychain') as icloud_keychain,
  countIf(properties.provider = 'google_password_manager') as google_password_manager,
  countIf(properties.provider = 'chrome_profile') as chrome_profile,
  countIf(properties.provider = 'chromium_profile') as chromium_profile,
  countIf(properties.provider = 'windows_hello') as windows_hello,
  countIf(properties.provider = 'microsoft_password_manager') as microsoft_password_manager,
  countIf(properties.provider = '1password') as \`1password\`,
  countIf(properties.provider = 'bitwarden') as bitwarden,
  countIf(properties.provider = 'nordpass') as nordpass,
  countIf(properties.provider = 'dashlane') as dashlane,
  countIf(properties.provider = 'proton_pass') as proton_pass,
  countIf(properties.provider = 'samsung_pass') as samsung_pass,
  countIf(properties.provider = 'yubikey') as yubikey,
  countIf(properties.provider = 'ledger') as ledger,
  countIf(properties.provider = 'trezor') as trezor,
  countIf(properties.provider = 'not_reported') as not_reported,
  countIf(properties.provider = 'other') as other,
  countIf(properties.provider = 'unknown') as unknown
from events
where event = 'passkey_ceremony' and properties.outcome = 'refused' and {filters}
group by reason
order by refusals desc`,
          "-30d",
          { display: "table" },
        ),
      },
      {
        name: "Phone-reach refusals by browser version",
        description:
          "Browser floors. phone_unreachable refusals as a share of laptop create and sign-in actions, per OS, browser and browser major version, campaign and wallet. A refusal before any request is sent once per page load. Browser names are as detected: Brave counts are incomplete and Brave versions are Chromium's. Groups under 5 actions are hidden.",
        query: hogql(
          `
select properties.os as os, properties.browser as browser, properties.browser_major as browser_major,
  countIf(properties.reason = 'phone_unreachable') as phone_unreachable,
  count() as laptop_attempts,
  round(phone_unreachable / nullIf(laptop_attempts, 0), 3) as phone_unreachable_rate
from events
where event = 'passkey_ceremony' and properties.device_class = 'laptop'
  and properties.ceremony in ('create', 'sign_in') and {filters}
group by os, browser, browser_major
having laptop_attempts >= 5
order by phone_unreachable_rate desc, laptop_attempts desc`,
          "-30d",
          { display: "table" },
        ),
      },
      {
        name: "Laptop sign-ups by phone check",
        description:
          "Laptop create attempts (not laptops) by OS, phone_reach and route, campaign and wallet. route is the first answered request's (same_device: this computer's own manager; unknown: none answered). Empty phone_reach: no check recorded. First-request closes: nothing created, one prompt; follow-up closes came after a passkey was made. prompt_closed also covers timeouts. Groups under 5 hidden.",
        query: hogql(
          `
select properties.os as os, properties.phone_reach as phone_reach, properties.route as route,
  count() as attempts,
  countIf(properties.outcome = 'succeeded') as succeeded,
  countIf(properties.credential_created = 'no' and properties.prompts = '1'
    and properties.reason = 'prompt_closed' and properties.elapsed in ('under_1s', '1_10s')) as first_closed_under_10s,
  countIf(properties.credential_created = 'no' and properties.prompts = '1'
    and properties.reason = 'prompt_closed' and properties.elapsed in ('10_60s', 'over_60s')) as first_closed_10s_plus,
  countIf(properties.credential_created = 'yes' and properties.reason = 'prompt_closed') as follow_up_closed
from events
where event = 'passkey_ceremony' and properties.device_class = 'laptop'
  and properties.ceremony = 'create' and {filters}
group by os, phone_reach, route
having attempts >= 5
order by attempts desc`,
          "-30d",
          { display: "table" },
        ),
      },
      {
        name: "Laptop route share by browser",
        description:
          "Laptop routes. Per browser, the share of laptop actions that showed a passkey request, by the route of the first answered request; each bar is 100%. Campaign and wallet. unknown means no request was answered or the route could not be told. Browsers under 5 actions are hidden.",
        query: hogql(
          `
select properties.browser as browser,
  count() as attempts,
  round(countIf(properties.route = 'same_device') / nullIf(attempts, 0), 3) as same_device,
  round(countIf(properties.route = 'phone_qr') / nullIf(attempts, 0), 3) as phone_qr,
  round(countIf(properties.route = 'security_key') / nullIf(attempts, 0), 3) as security_key,
  round(countIf(properties.route = 'unknown') / nullIf(attempts, 0), 3) as unknown
from events
where event = 'passkey_ceremony' and properties.device_class = 'laptop'
  and properties.prompts in ('1', '2+') and {filters}
group by browser
having attempts >= 5
order by attempts desc`,
          "-30d",
          {
            display: "stackedBar100",
            x: "browser",
            y: ["same_device", "phone_qr", "security_key", "unknown"],
            percent: true,
          },
        ),
      },
      {
        name: "Laptop outcome by browser and route",
        description:
          "Laptop routes. Success, cancel, refusal and failure rates with counts, per browser and route, over laptop actions that showed a passkey request (abandoned actions count in the total). Campaign and wallet. Only in_app_cancel is surely the user's choice: prompt_closed can also be a timeout or no matching passkey. Groups under 5 actions are hidden.",
        query: hogql(
          `
select properties.browser as browser, properties.route as route,
  count() as attempts,
  countIf(properties.outcome = 'succeeded') as succeeded,
  countIf(properties.outcome = 'cancelled') as cancelled,
  countIf(properties.outcome = 'refused') as refused,
  countIf(properties.outcome = 'failed') as failed,
  countIf(properties.outcome = 'abandoned') as abandoned,
  round(succeeded / nullIf(attempts, 0), 3) as success_rate,
  round(cancelled / nullIf(attempts, 0), 3) as cancel_rate,
  round(refused / nullIf(attempts, 0), 3) as refusal_rate,
  round(failed / nullIf(attempts, 0), 3) as failure_rate
from events
where event = 'passkey_ceremony' and properties.device_class = 'laptop'
  and properties.prompts in ('1', '2+') and {filters}
group by browser, route
having attempts >= 5
order by browser, attempts desc`,
          "-30d",
          { display: "table" },
        ),
      },
      {
        name: "Success rate by OS and browser, weekly",
        description:
          "Breakage detection. Weekly success rate for the seven OS and browser pairs with the most actions: succeeded / actions that showed a passkey request, leaving out abandoned. Campaign and wallet. Browser names are as detected (Brave counts are incomplete). A pair's week under 5 actions is hidden; the current-week table lists every pair.",
        query: hogql(
          `
select s.week as week, s.os_browser as os_browser, s.succeeded as succeeded, s.attempts as attempts,
  round(s.succeeded / nullIf(s.attempts, 0), 3) as success_rate
from (
  select toStartOfWeek(timestamp) as week,
    concat(properties.os, ' · ', properties.browser) as os_browser,
    countIf(properties.outcome = 'succeeded') as succeeded,
    count() as attempts
  from events
  where event = 'passkey_ceremony' and properties.prompts in ('1', '2+')
    and properties.outcome != 'abandoned' and {filters}
  group by week, os_browser
  having attempts >= 5
) s
join (
  select concat(properties.os, ' · ', properties.browser) as os_browser, count() as n
  from events
  where event = 'passkey_ceremony' and properties.prompts in ('1', '2+')
    and properties.outcome != 'abandoned' and {filters}
  group by os_browser
  order by n desc, os_browser
  limit 7
) t on t.os_browser = s.os_browser
order by week, os_browser`,
          "-90d",
          {
            display: "line",
            x: "week",
            y: ["success_rate"],
            seriesBy: "os_browser",
            percent: true,
          },
        ),
      },
      {
        name: "Success rate by OS and browser, current week",
        description:
          "Breakage detection. This week's success rate for every OS and browser pair, with counts, defined as in the weekly line. Always the current calendar week: a wider date filter does not extend it. Pairs under 5 actions are hidden.",
        query: hogql(
          `
select properties.os as os, properties.browser as browser,
  countIf(properties.outcome = 'succeeded') as succeeded,
  count() as attempts,
  round(succeeded / nullIf(attempts, 0), 3) as success_rate
from events
where event = 'passkey_ceremony' and properties.prompts in ('1', '2+')
  and properties.outcome != 'abandoned' and timestamp >= toStartOfWeek(now()) and {filters}
group by os, browser
having attempts >= 5
order by attempts desc`,
          "-7d",
          { display: "table" },
        ),
      },
      {
        name: "Campaign passkey step outcome split",
        description:
          "Launch loss. Campaign passkey actions per day by final outcome, including those that ended before any request (phone unreachable, or cancelled while checking the phone). The campaign creates passkeys and sends sign-ins to the wallet, so recent days are creations; sign-ins appear only on older days. Days under 5 actions are hidden.",
        query: hogql(
          `
select toStartOfDay(timestamp) as day,
  count() as attempts,
  countIf(properties.outcome = 'succeeded') as succeeded,
  countIf(properties.outcome = 'cancelled') as cancelled,
  countIf(properties.outcome = 'refused') as refused,
  countIf(properties.outcome = 'failed') as failed,
  countIf(properties.outcome = 'abandoned') as abandoned
from events
where event = 'passkey_ceremony' and properties.platform = 'campaign-web'
  and properties.ceremony in ('create', 'sign_in') and {filters}
group by day
having attempts >= 5
order by day`,
          "-30d",
          {
            display: "stackedBar",
            x: "day",
            y: ["succeeded", "cancelled", "refused", "failed", "abandoned"],
          },
        ),
      },
      {
        name: "First passkey attempt success, weekly",
        description:
          "Launch loss. Weekly success share of the first action in a page load that showed a passkey request (attempt = 1); a reload starts again from 1. Abandoned first attempts count in the denominator. Campaign and wallet. Weeks under 5 first attempts are hidden.",
        query: hogql(
          `
select toStartOfWeek(timestamp) as week,
  countIf(properties.outcome = 'succeeded') as succeeded,
  count() as first_attempts,
  round(succeeded / nullIf(first_attempts, 0), 3) as success_rate
from events
where event = 'passkey_ceremony' and properties.attempt = '1' and {filters}
group by week
having first_attempts >= 5
order by week`,
          "-90d",
          { display: "line", x: "week", y: ["success_rate"], percent: true },
        ),
      },
      {
        name: "Sign-in second-request rate",
        description:
          "Launch loss. Share of sign-ins that showed two or more passkey requests, out of sign-ins that showed at least one. Sign-ins happen in the wallet (web and web-signup), plus campaign sign-ins from before the campaign sent people to the wallet. Weeks under 5 sign-ins are hidden.",
        query: hogql(
          `
select toStartOfWeek(timestamp) as week,
  countIf(properties.prompts = '2+') as second_requests,
  count() as sign_ins,
  round(second_requests / nullIf(sign_ins, 0), 3) as second_request_rate
from events
where event = 'passkey_ceremony' and properties.ceremony = 'sign_in'
  and properties.prompts in ('1', '2+') and {filters}
group by week
having sign_ins >= 5
order by week`,
          "-90d",
          { display: "line", x: "week", y: ["second_request_rate"], percent: true },
        ),
      },
      {
        name: "Last request duration by route",
        description:
          "Breakage detection. Actions with exactly one passkey request, per route and outcome, stacked by how long that request took. Only one-request actions count, because route describes the first answered request and duration the last. Campaign and wallet. Groups under 5 actions are hidden.",
        query: hogql(
          `
select concat(properties.route, ' · ', properties.outcome) as route_outcome,
  count() as attempts,
  countIf(properties.elapsed = 'under_1s') as under_1s,
  countIf(properties.elapsed = '1_10s') as from_1s_to_10s,
  countIf(properties.elapsed = '10_60s') as from_10s_to_60s,
  countIf(properties.elapsed = 'over_60s') as over_60s
from events
where event = 'passkey_ceremony' and properties.prompts = '1' and {filters}
group by route_outcome
having attempts >= 5
order by route_outcome`,
          "-30d",
          {
            display: "stackedBar",
            x: "route_outcome",
            y: ["under_1s", "from_1s_to_10s", "from_10s_to_60s", "over_60s"],
          },
        ),
      },
      {
        name: "Wallet transaction-approval outcomes by flow",
        formerNames: ["Wallet approve_tx outcomes by flow"],
        description:
          "Breakage detection. Wallet transaction approvals per flow, stacked by outcome. Only browsers that agreed to analytics report. Flows under 5 approvals are hidden.",
        query: hogql(
          `
select properties.flow as flow,
  count() as approvals,
  countIf(properties.outcome = 'succeeded') as succeeded,
  countIf(properties.outcome = 'cancelled') as cancelled,
  countIf(properties.outcome = 'refused') as refused,
  countIf(properties.outcome = 'failed') as failed,
  countIf(properties.outcome = 'abandoned') as abandoned
from events
where event = 'passkey_ceremony' and properties.platform = 'web'
  and properties.ceremony = 'approve_tx' and {filters}
group by flow
having approvals >= 5
order by approvals desc`,
          "-30d",
          {
            display: "stackedBar",
            x: "flow",
            y: ["succeeded", "cancelled", "refused", "failed", "abandoned"],
          },
        ),
      },
    ],
  },
  {
    name: "Signup flow",
    description:
      "How far signups and tag changes get, as step counts and step-to-step ratios over the selected range. The events carry no identifier, so a ratio compares counts in one range, not a group of people followed through, and each step is dated to its own hour.",
    insights: [
      {
        name: "Signup conversion",
        description:
          "Signup steps in the range, counted once by uuid, ending when the registration deposit is first funded. Each step is a percent of the one before (_pct); funded_of_landed_pct is the whole chain. get_started counts Get started clicks and ticket passkey requests; accounts counts new passkeys only. A ticket signup owes no deposit, so it stops at completed (see Golden ticket conversion).",
        query: hogql(
          `
select landed, get_started, passkeys, accounts, completed, deposit_funded,
  round(100 * get_started / nullIf(landed, 0), 1) as get_started_pct,
  round(100 * passkeys / nullIf(get_started, 0), 1) as passkeys_pct,
  round(100 * accounts / nullIf(passkeys, 0), 1) as accounts_pct,
  round(100 * completed / nullIf(accounts, 0), 1) as completed_pct,
  round(100 * deposit_funded / nullIf(completed, 0), 1) as deposit_funded_pct,
  round(100 * deposit_funded / nullIf(landed, 0), 1) as funded_of_landed_pct
from (
  select countIf(event = 'onboarding_started') as landed,
    countIf(event = 'onboarding_create_attempted') as get_started,
    countIf(event = 'passkey_ceremony') as passkeys,
    countIf(event = 'onboarding_account_created' and mode = 'create') as accounts,
    countIf(event = 'onboarding_completed') as completed,
    countIf(event = 'registration_deposit_funded') as deposit_funded
  from (
    select distinct uuid, event, properties.mode as mode
    from events
    where (event in ('onboarding_started', 'onboarding_create_attempted',
        'onboarding_account_created', 'onboarding_completed', 'registration_deposit_funded')
      or (event = 'passkey_ceremony' and properties.platform = 'web-signup'
        and properties.ceremony = 'create' and properties.outcome = 'succeeded'))
      and {filters}
  )
)`,
          "-7d",
          { display: "table" },
        ),
      },
      {
        name: "Golden ticket conversion",
        description:
          "Link-paid signups, once by uuid: links that offered to pay for an account, by ticket or at the name's price (shown), their passkey requests (attempts), accounts made with a new passkey (passkeys). Each step is a percent of the one before; passkeys_of_shown_pct is the whole chain. Claiming the payment is not counted. shown and attempts exist only since the ticket flow joined the stream.",
        query: hogql(
          `
select shown, attempts, passkeys,
  round(100 * attempts / nullIf(shown, 0), 1) as attempts_pct,
  round(100 * passkeys / nullIf(attempts, 0), 1) as passkeys_pct,
  round(100 * passkeys / nullIf(shown, 0), 1) as passkeys_of_shown_pct
from (
  select countIf(event = 'onboarding_started' and entry = 'ticket') as shown,
    countIf(event = 'onboarding_create_attempted' and entry = 'ticket') as attempts,
    countIf(event = 'onboarding_account_created' and route = 'ticket' and mode = 'create') as passkeys
  from (
    select distinct uuid, event, properties.entry as entry, properties.route as route,
      properties.mode as mode
    from events
    where event in ('onboarding_started', 'onboarding_create_attempted', 'onboarding_account_created')
      and {filters}
  )
)`,
          "-30d",
          { display: "table" },
        ),
      },
      {
        name: "Signup completion by day",
        description:
          "Per day: Get started clicks (with ticket passkey requests) and completed signups as a percent of landings (with ticket offers). Steps are dated to their own hour, so a signup that spans midnight counts on two days.",
        query: hogql(
          `
select day,
  round(100 * get_started / nullIf(landed, 0), 1) as get_started_pct,
  round(100 * completed / nullIf(landed, 0), 1) as completed_pct
from (
  select toStartOfDay(timestamp) as day,
    countIf(event = 'onboarding_started') as landed,
    countIf(event = 'onboarding_create_attempted') as get_started,
    countIf(event = 'onboarding_completed') as completed
  from (
    select distinct uuid, event, timestamp
    from events
    where event in ('onboarding_started', 'onboarding_create_attempted', 'onboarding_completed')
      and {filters}
  )
  group by day
)
order by day`,
          "-30d",
          { display: "line", x: "day", y: ["get_started_pct", "completed_pct"] },
        ),
      },
      {
        name: "Time to sign up",
        description:
          "Median and p90 time from the Create wallet screen to a completed signup, and the median time of the passkey and key step on its own.",
        query: trends([
          ev("onboarding_completed", {
            math: "median",
            mathProperty: "total_duration_ms",
            label: "Signup, median ms",
          }),
          ev("onboarding_completed", {
            math: "p90",
            mathProperty: "total_duration_ms",
            label: "Signup, p90 ms",
          }),
          ev("onboarding_account_created", {
            math: "median",
            mathProperty: "duration_ms",
            label: "Passkey and keys, median ms",
          }),
        ]),
      },
      {
        name: "Signup passkey outcomes",
        description:
          "Passkey creations the signup opened, by outcome. A cancel is the sheet closed or dismissed; a refusal is the wallet's passkey policy turning the answer down. The Passkeys dashboard splits these by browser and route.",
        query: hogql(
          `
select toStartOfDay(timestamp) as day,
  countIf(outcome = 'succeeded') as succeeded,
  countIf(outcome = 'cancelled') as cancelled,
  countIf(outcome = 'refused') as refused,
  countIf(outcome = 'failed') as failed,
  countIf(outcome = 'abandoned') as abandoned
from (
  select distinct uuid, timestamp, properties.outcome as outcome
  from events
  where event = 'passkey_ceremony' and properties.platform = 'web-signup'
    and properties.ceremony = 'create' and {filters}
)
group by day order by day`,
          "-30d",
          {
            display: "stackedBar",
            x: "day",
            y: ["succeeded", "cancelled", "refused", "failed", "abandoned"],
          },
        ),
      },
      {
        name: "Wallet in-app browser cards shown",
        description:
          "The open-this-in-your-browser card in an app's built-in browser, by the app it came from: the first display per page load per moment. Filter when for up_front (before any passkey request) or after_miss (after a failed one), and screen for the enter page or the signup. Displays, not people: a reload counts again; a page that shows the card on both screens counts once.",
        query: trends([ev("onboarding_in_app_shown", { label: "Cards shown" })], {
          breakdown: ["in_app"],
        }),
      },
      {
        name: "Wallet in-app browser card taps",
        description:
          "Taps on the card's controls: Open in browser, Copy link, or the Play Store link (update_link). Taps, not departures: a tap may not leave the app and may repeat, and leaving through the app's own menu sends nothing, so taps over cards shown is neither a floor nor a ceiling on people who left.",
        query: trends([ev("onboarding_in_app_exit", { label: "Card taps" })], {
          breakdown: ["control"],
        }),
      },
      {
        name: "Wallet phone hand-off shown",
        description:
          "The QR code and link that Your phone opens on the sign-up sheet where this computer can't reach a phone, by os. Every showing counts, so Back and Continue again count twice: displays, not people. A paylink's sign-up hands over the paylink itself; any other, the home page with the visit's invite.",
        query: trends([ev("onboarding_phone_handoff_shown", { label: "Codes shown" })], {
          breakdown: ["os"],
        }),
      },
      {
        name: "Wallet phone hand-off taps",
        description:
          "Taps on the hand-off's Copy link (copy_link) and Back (back). Every tap counts. Scanning the code sends nothing, so taps over codes shown is not a share of people who moved to the phone.",
        query: trends([ev("onboarding_phone_handoff_exit", { label: "Taps" })], {
          breakdown: ["control"],
        }),
      },
      {
        name: "Registration deposit conversion",
        description:
          "Registration deposits in the range: addresses shown, funded, swept, and quotes that lapsed unfunded, with funded as a percent of shown and swept as a percent of funded. A ticket signup asks no deposit.",
        query: hogql(
          `
select shown, funded, swept, lapsed,
  round(100 * funded / nullIf(shown, 0), 1) as funded_pct,
  round(100 * swept / nullIf(funded, 0), 1) as swept_pct
from (
  select countIf(event = 'registration_deposit_shown') as shown,
    countIf(event = 'registration_deposit_funded') as funded,
    countIf(event = 'registration_deposit_swept') as swept,
    countIf(event = 'registration_lapsed') as lapsed
  from (
    select distinct uuid, event
    from events
    where event in ('registration_deposit_shown', 'registration_deposit_funded',
        'registration_deposit_swept', 'registration_lapsed')
      and {filters}
  )
)`,
          "-30d",
          { display: "table" },
        ),
      },
      {
        name: "Tag-change conversion",
        description:
          "Tag changes from Settings in the range: opened, a route chosen, confirmed, funded and registered, each as a percent of the step before, plus every exit. Tag-change exits on the Signup funnel splits the exits.",
        query: hogql(
          `
select opened, routes_chosen, confirmed, funded, registered, abandoned,
  round(100 * routes_chosen / nullIf(opened, 0), 1) as routes_chosen_pct,
  round(100 * confirmed / nullIf(routes_chosen, 0), 1) as confirmed_pct,
  round(100 * funded / nullIf(confirmed, 0), 1) as funded_pct,
  round(100 * registered / nullIf(funded, 0), 1) as registered_pct
from (
  select countIf(event = 'tag_change_opened') as opened,
    countIf(event = 'tag_change_route_chosen') as routes_chosen,
    countIf(event = 'tag_change_confirmed') as confirmed,
    countIf(event = 'tag_change_funded') as funded,
    countIf(event = 'tag_change_registered') as registered,
    countIf(event = 'tag_change_abandoned') as abandoned
  from (
    select distinct uuid, event
    from events
    where event in ('tag_change_opened', 'tag_change_route_chosen', 'tag_change_confirmed',
        'tag_change_funded', 'tag_change_registered', 'tag_change_abandoned')
      and {filters}
  )
)`,
          "-30d",
          { display: "table" },
        ),
      },
      {
        name: "Time to change tag",
        description:
          "Median time from Change tag confirmed to the funding batch mined, and from funded to the new tag registered.",
        query: trends([
          ev("tag_change_funded", {
            math: "median",
            mathProperty: "duration_ms",
            label: "Confirmed to funded, median ms",
          }),
          ev("tag_change_registered", {
            math: "median",
            mathProperty: "duration_ms",
            label: "Funded to registered, median ms",
          }),
        ]),
      },
    ],
  },
  {
    name: "Upgrade",
    description: `The v5 to v6 upgrade in the wallet (internal-docs/analytics/dashboards.md). Consenting devices only. Production chain numbers: [daily digest](${UPGRADE_DIGEST_URL}), [v5 DAI portal in Grafana](${UPGRADE_GRAFANA_URL}).`,
    insights: [
      {
        name: "Upgrade funnel",
        description:
          "The upgrade prompt shown, an upgrade started and the upgrade completed, within 14 days.",
        query: funnel([
          ev("migration_prompted", {
            label: "Prompt shown",
            filters: [where("action", "shown")],
          }),
          ev("migration_started", { label: "Started" }),
          ev("migration_completed", { label: "Completed" }),
        ]),
      },
      {
        name: "Upgrade prompt answers",
        description:
          "What users do with the prompt: upgrade, withdraw instead, or close the approval sheet.",
        query: trends(
          [ev("migration_prompted", { label: "Answers", filters: [whereNot("action", "shown")] })],
          { breakdown: ["action"] },
        ),
      },
      {
        name: "Time to upgrade",
        description:
          "The median and p90 time from the first start to the end, in this browser, across page loads.",
        query: trends([
          ev("migration_completed", {
            math: "median",
            mathProperty: "duration_ms",
            label: "Start to end, median ms",
          }),
          ev("migration_completed", {
            math: "p90",
            mathProperty: "duration_ms",
            label: "Start to end, p90 ms",
          }),
        ]),
      },
      {
        name: "Time to each upgrade stage",
        description:
          "The median time from the start to the first entry into each stage of the run.",
        query: trends(
          [
            ev("migration_stage", {
              math: "median",
              mathProperty: "since_start_ms",
              label: "Start to stage, median ms",
            }),
          ],
          { breakdown: ["stage"] },
        ),
      },
      {
        name: "Upgrade failures",
        description:
          "Stops and shown errors by the last stage reached, kind and code; check is a failed check.",
        query: trends([ev("migration_step_failed", { label: "Failures" })], {
          breakdown: ["step", "kind", "code"],
        }),
      },
      {
        name: "Upgrade restarts",
        description: "Restarts after a stop, and the median time since the upgrade last moved.",
        query: trends(
          [
            ev("migration_resumed", { label: "Restarts" }),
            ev("migration_resumed", {
              math: "median",
              mathProperty: "gap_ms",
              label: "Restart gap, median ms",
            }),
          ],
          { breakdown: ["stage"] },
        ),
      },
    ],
  },
  {
    name: "Backup passkey",
    description:
      "Adding a backup passkey in the wallet (internal-docs/analytics/dashboards.md §7b): the sheet, the add, its payment and the account's change to two passkeys. Consenting devices only.",
    insights: [
      {
        name: "Backup sheet to protected",
        description:
          "From the Passkeys sheet opening on its keys screen to the account protected, within 30 days: Add tapped, Add found ready (its Continue tapped on Before you start), the passkey added, the payment sent and the change done.",
        query: funnel(
          [
            ev("backup_sheet_opened", {
              label: "Sheet opened",
              filters: [where("screen", "keys")],
            }),
            ev("backup_add_tapped", { label: "Add tapped" }),
            ev("backup_add_checked", { label: "Add ready", filters: [where("entry", "ready")] }),
            ev("backup_passkey_add", {
              label: "Passkey added",
              filters: [where("outcome", "succeeded")],
            }),
            ev("backup_pay_submitted", { label: "Paid" }),
            ev("backup_rotation_phase", { label: "Protected", filters: [where("phase", "done")] }),
          ],
          { windowDays: 30 },
        ),
      },
      {
        name: "Backup add, step by step",
        description:
          "From Add found ready (its Continue tapped on Before you start) to the change done, within 14 days, by where the passkey is saved (the add step's choice): the passkey added, the change signed, paid, funded, the account switched to both passkeys (rerooted) and done.",
        query: funnel(
          [
            ev("backup_add_checked", { label: "Add ready", filters: [where("entry", "ready")] }),
            ev("backup_passkey_add", {
              label: "Passkey added",
              filters: [where("outcome", "succeeded")],
            }),
            ev("backup_rotation_phase", { label: "Signed", filters: [where("phase", "signed")] }),
            ev("backup_pay_submitted", { label: "Paid" }),
            ev("backup_rotation_phase", { label: "Funded", filters: [where("phase", "funded")] }),
            ev("backup_rotation_phase", {
              label: "Rerooted",
              filters: [where("phase", "rerooted")],
            }),
            ev("backup_rotation_phase", { label: "Done", filters: [where("phase", "done")] }),
          ],
          { breakdown: "choice", breakdownStep: 1 },
        ),
      },
      {
        name: "Backup unblocking",
        description:
          "From an add found blocked or short of balance to the passkey added, within 7 days, by what blocked it: a way out taken, an add found ready (its Continue tapped on Before you start), the passkey added.",
        query: funnel(
          [
            ev("backup_add_checked", {
              label: "Blocked add",
              filters: [where("entry", "blocked", "low_balance")],
            }),
            ev("backup_block_action", { label: "Way out taken" }),
            ev("backup_add_checked", { label: "Ready add", filters: [where("entry", "ready")] }),
            ev("backup_passkey_add", {
              label: "Passkey added",
              filters: [where("outcome", "succeeded")],
            }),
          ],
          { breakdown: "block", windowDays: 7 },
        ),
      },
      {
        name: "Where backups are saved",
        description:
          "Places picked for the backup passkey, by the pick (choice) and the place the picker opened on (default). A pick equal to its default kept it.",
        query: trends([ev("backup_place_chosen", { label: "Places picked" })], {
          breakdown: ["choice", "default"],
        }),
      },
      {
        name: "Backup add outcome by place",
        description:
          "Backup passkey adds by where the passkey is saved, stacked to 100% by outcome. none is an add with no picker. Adds from builds that send no place are left out.",
        query: hogql(
          `
select properties.choice as choice,
  countIf(properties.outcome = 'succeeded') as succeeded,
  countIf(properties.outcome = 'cancelled') as cancelled,
  countIf(properties.outcome = 'refused') as refused,
  countIf(properties.outcome = 'failed') as failed
from events
where event = 'backup_passkey_add' and properties.choice is not null and {filters}
group by choice
order by choice`,
          "-30d",
          {
            display: "stackedBar100",
            x: "choice",
            y: ["succeeded", "cancelled", "refused", "failed"],
          },
        ),
      },
      {
        name: "Backup speed",
        description:
          "Backup payments by the speed picked (standard or faster) and whether faster was offered, blocked or not on offer (none).",
        query: trends([ev("backup_pay_submitted", { label: "Payments" })], {
          breakdown: ["speed", "faster"],
        }),
      },
      {
        name: "Backup entry blocks",
        description:
          "What each Add tap found, once (entry: ready when Before you start's Continue is tapped; blocked, low_balance, unavailable, first_passkey or unreadable as that sheet opens) and, on a blocked sheet, what held the backup back (block). A tap that leaves Before you start without Continue, or closes the sheet while it loads, is not counted.",
        query: trends([ev("backup_add_checked", { label: "Add checks" })], {
          breakdown: ["entry", "block"],
        }),
      },
      {
        name: "Backup failures",
        description:
          "Failed backup steps by step and kind, and the failure sheet's answers by the control tapped (retry, phone, back, cancel, keys, check, report).",
        query: trends(
          [
            ev("backup_step_failed", { label: "Failed steps" }),
            ev("backup_failure_answered", { label: "Failure sheet answers" }),
          ],
          { breakdown: ["step", "kind", "control"] },
        ),
      },
      {
        name: "Backup abandonment",
        description:
          "Leave prompts by kind (leave the sheet or cancel the backup) and answer (stay or confirm), and cancelled backups, both by the rotation's phase.",
        query: trends(
          [
            ev("backup_leave_prompted", { label: "Leave prompts" }),
            ev("backup_cancelled", { label: "Cancelled" }),
          ],
          { breakdown: ["kind", "answer", "phase"] },
        ),
      },
      {
        name: "Backup approval prompts",
        description:
          "Passkey approvals the backup asks for (the account change, its funding and the move), per day, stacked by outcome. Only browsers that agreed to analytics report.",
        query: hogql(
          `
select toStartOfDay(timestamp) as day,
  countIf(properties.outcome = 'succeeded') as succeeded,
  countIf(properties.outcome = 'cancelled') as cancelled,
  countIf(properties.outcome = 'refused') as refused,
  countIf(properties.outcome = 'failed') as failed,
  countIf(properties.outcome = 'abandoned') as abandoned
from events
where event = 'passkey_ceremony' and properties.platform = 'web'
  and properties.ceremony = 'approve_tx' and properties.flow = 'backup' and {filters}
group by day order by day`,
          "-30d",
          {
            display: "stackedBar",
            x: "day",
            y: ["succeeded", "cancelled", "refused", "failed", "abandoned"],
          },
        ),
      },
      {
        name: "Time to protected",
        description:
          "The median and p90 time from the add's start to the account protected (phase done), and the median time since the previous phase, by phase. A phase reported after a gap sends neither time.",
        query: trends(
          [
            ev("backup_rotation_phase", {
              math: "median",
              mathProperty: "since_start_ms",
              filters: [where("phase", "done")],
              label: "Start to done, median ms",
            }),
            ev("backup_rotation_phase", {
              math: "p90",
              mathProperty: "since_start_ms",
              filters: [where("phase", "done")],
              label: "Start to done, p90 ms",
            }),
            ev("backup_rotation_phase", {
              math: "median",
              mathProperty: "prev_phase_ms",
              label: "Since previous phase, median ms",
            }),
          ],
          { breakdown: ["phase"] },
        ),
      },
      {
        name: "Backup delays and stranded funding",
        description:
          "Paid adds held up, by delay (the route, the sponsor's uses, or late); stranded backup fundings, by where they stand (held, sent, recovered, empty); and saved rotations this device could not read.",
        query: trends(
          [
            ev("backup_delayed", { label: "Delays" }),
            ev("backup_recovery", { label: "Stranded fundings" }),
            ev("backup_rotation_unreadable", { label: "Unreadable rotations" }),
          ],
          { breakdown: ["delay", "state"] },
        ),
      },
      {
        name: "Backup sign-ins",
        description:
          "Sign-ins whose passkey is a backup, by outcome and route: the sign-in screen (enter) or the unlock.",
        query: trends([ev("backup_passkey_sign_in", { label: "Sign-ins" })], {
          breakdown: ["outcome", "route"],
        }),
      },
      {
        name: "Funds at the earlier address",
        description:
          "Checks of the account's earlier address for funds sent after the backup, by result (empty, found, unclaimed, incomplete), and moves of those funds, by how they ended (moved, partial, declined, refused, stuck, failed).",
        query: trends(
          [
            ev("account_history_checked", { label: "Checks" }),
            ev("account_history_move_ended", { label: "Moves ended" }),
          ],
          { breakdown: ["result", "outcome"] },
        ),
      },
    ],
  },
  {
    name: "Marketing site",
    description:
      "zk.money page views, outbound clicks, film opens and sections reached (internal-docs/analytics/dashboards.md, Marketing site). The page sends no identifier and asks no consent: every panel counts events, never people.",
    insights: [
      {
        name: "Page views by source",
        description:
          "zk.money page loads by where the visit came from: a known utm_source, else the referrer's site, in the wallet's source values. Loads, not visitors: a reload counts again. /welcome-back loads count in the Welcome-back funnel and waitlist page loads in Waitlist page views instead.",
        query: trends(
          [
            ev("marketing_landing_view", {
              label: "Page views",
              filters: [whereNot("page", "welcome_back", "waitlist", "mobile_app", "card", "beta")],
            }),
          ],
          {
            breakdown: ["source"],
          },
        ),
      },
      {
        name: "Clicks by call to action",
        description:
          "Clicks on the page's wallet, docs, desktop and GitHub links, by the link's place on the page. The wallet reports the arrival under the visit's original source, not as zk.money.",
        query: trends([ev("marketing_cta_clicked", { label: "Clicks" })], {
          breakdown: ["cta"],
        }),
      },
      {
        name: "Waitlist page views",
        description:
          "Loads of /waitlist/ and the campaign pages /mobile-app/, /card/ and /beta/, by page. Loads, not visitors.",
        query: trends(
          [
            ev("marketing_landing_view", {
              label: "Page views",
              filters: [where("page", "waitlist", "mobile_app", "card", "beta")],
            }),
          ],
          { breakdown: ["page"] },
        ),
      },
      {
        name: "Waitlist joins by list",
        description:
          "Signups the API accepted, by the list the page joins. A repeat signup counts again; the waitlist holds one row per email.",
        query: trends([ev("marketing_waitlist_joined", { label: "Joins" })], {
          breakdown: ["list"],
        }),
      },
      {
        name: "Waitlist joins by source and campaign",
        description:
          "Signups by where the visit came from and its utm_campaign, mapped to the site's campaigns or other.",
        query: trends([ev("marketing_waitlist_joined", { label: "Joins" })], {
          breakdown: ["source", "campaign"],
        }),
      },
      {
        name: "Waitlist joins from the wallet",
        description:
          "Signups that came from a link inside the wallet app (utm_source=wallet), by the screen's campaign. The Investments screen sends investments.",
        query: trends(
          [
            ev("marketing_waitlist_joined", {
              label: "Joins",
              filters: [where("source", "wallet")],
            }),
          ],
          { breakdown: ["campaign"] },
        ),
      },
      {
        name: "Film opens",
        description: 'Opens of the "Watch with sound" film dialog.',
        query: trends([ev("marketing_film_opened", { label: "Film opens" })]),
      },
      {
        name: "Sections reached",
        description:
          "Page loads that showed each section, top to bottom: how far down the page visitors get. A section counts once per load, when half of it is on screen or it fills half the screen.",
        query: trends([ev("marketing_section_viewed", { label: "Sections reached" })], {
          breakdown: ["section"],
        }),
      },
      {
        name: "Welcome-back funnel per day",
        description:
          "The past-user offer, by day: /welcome-back views and Verify clicks by whether paylinks were left (left) or not (claimed), then the wallet's checks by whether they earned a paylink, past users' accounts, and free past-user name picks, abandoned ones too. The wallet counts land hourly. Unjoined streams: counts per day, not a per-person conversion.",
        query: hogql(
          `
select toStartOfDay(timestamp) as day,
  countIf(event = 'marketing_landing_view' and offer = 'left') as views_links_left,
  countIf(event = 'marketing_landing_view' and offer = 'claimed') as views_none_left,
  countIf(event = 'marketing_cta_clicked' and offer = 'left') as verify_links_left,
  countIf(event = 'marketing_cta_clicked' and offer = 'claimed') as verify_none_left,
  countIf(event = 'past_user_check' and outcome in ('passed', 'linked') and link) as passes_with_link,
  countIf(event = 'past_user_check' and outcome in ('passed', 'linked') and not link) as passes_without_link,
  countIf(event = 'past_user_check' and outcome not in ('passed', 'linked')) as checks_not_passed,
  countIf(event = 'onboarding_account_created' and route = 'past_user') as past_user_accounts,
  countIf(event = 'name_route_chosen' and route = 'past_user') as free_name_picks
from (
  select distinct uuid, event, timestamp, properties.offer as offer,
    properties.outcome as outcome, properties.link = true as link, properties.route as route
  from events
  where (
      (event = 'marketing_landing_view' and properties.page = 'welcome_back')
      or (event = 'marketing_cta_clicked' and properties.cta = 'welcome_back_verify')
      or event in ('past_user_check', 'onboarding_account_created', 'name_route_chosen')
    )
    and {filters}
)
group by day order by day desc`,
          "-60d",
          { display: "table" },
        ),
      },
    ],
  },
  {
    name: "Website funnel",
    description:
      "zk.money visits through to wallet signups (internal-docs/analytics/dashboards.md, Website funnel). The site's pings and the wallet's signup stream carry no identifier and never join: each step is a count of events in the range, not people followed through. Wallet steps count only arrivals the wallet tagged via=site, dated to the hour.",
    insights: [
      {
        name: "Website funnel per day",
        description:
          "Per day: site clicks on Create account and Sign in, then what the wallet saw arriving from the site (channel site): landings, signups started, accounts created with a new passkey, and signups that ended with a confirmed tag. Rows are counted once by uuid. Counts per step, not a per-person conversion.",
        query: hogql(
          `
select toStartOfDay(timestamp) as day,
  countIf(event = 'marketing_cta_clicked' and cta in (${quoted(
    SITE_CREATE_CTAS,
  )})) as create_account_clicks,
  countIf(event = 'marketing_cta_clicked' and cta in (${quoted(
    SITE_SIGN_IN_CTAS,
  )})) as sign_in_clicks,
  countIf(event = 'landing_viewed' and channel = 'site') as wallet_arrivals,
  countIf(event = 'onboarding_started' and channel = 'site') as signups_started,
  countIf(event = 'onboarding_account_created' and channel = 'site' and mode = 'create') as passkeys_created,
  countIf(event = 'onboarding_completed' and channel = 'site' and named = true) as tags_confirmed
from (
  select distinct uuid, event, timestamp, properties.cta as cta, properties.channel as channel,
    properties.mode as mode, properties.named as named
  from events
  where event in ('marketing_cta_clicked', 'landing_viewed', 'onboarding_started', 'onboarding_account_created', 'onboarding_completed')
    and {filters}
)
group by day order by day desc`,
          "-30d",
          { display: "table" },
        ),
      },
      {
        name: "Website funnel by source",
        description:
          "The wallet's site arrivals and their signup steps by the website visit's source (utm_source bucket, else the referrer's site), next to the site's own page loads by source. Rows are counted once by uuid.",
        query: hogql(
          `
select ifNull(source, 'unknown') as source_bucket,
  countIf(event = 'marketing_landing_view') as site_page_loads,
  countIf(event = 'landing_viewed' and channel = 'site') as wallet_arrivals,
  countIf(event = 'onboarding_started' and channel = 'site') as signups_started,
  countIf(event = 'onboarding_account_created' and channel = 'site' and mode = 'create') as passkeys_created,
  countIf(event = 'onboarding_completed' and channel = 'site' and named = true) as tags_confirmed
from (
  select distinct uuid, event, properties.source as source, properties.channel as channel,
    properties.mode as mode, properties.named as named
  from events
  where event in ('marketing_landing_view', 'landing_viewed', 'onboarding_started', 'onboarding_account_created', 'onboarding_completed')
    and {filters}
)
group by source_bucket order by site_page_loads desc`,
          "-30d",
          { display: "table" },
        ),
      },
      {
        name: "Site clicks by button",
        description:
          "Clicks on every link of the site, Create account and Sign in included, by the link's place on the page (data-cta).",
        query: trends([ev("marketing_cta_clicked", { label: "Clicks" })], {
          breakdown: ["cta"],
        }),
      },
      {
        name: "Tag picker results",
        description:
          "The homepage tag picker's settled checks by what they said: available, taken, invalid, or unknown when the answer could not be read. The tag itself is never sent.",
        query: trends([ev("marketing_tag_checked", { label: "Checks" })], {
          breakdown: ["tag_result"],
        }),
      },
      {
        name: "Tag picker suggestions and claims",
        description:
          "Taps on a suggested tag after a taken result, and clicks on Claim with the check's result at the click.",
        query: trends([
          ev("marketing_tag_suggestion_tapped", { label: "Suggestion taps" }),
          ev("marketing_tag_claim_clicked", { label: "Claim clicks" }),
        ]),
      },
      {
        name: "Site page loads by device and browser",
        description:
          "Site page loads by device class and browser family, which the API reads from the request's User-Agent into fixed buckets.",
        query: hogql(
          `
select ifNull(properties.device_class, 'unknown') as device,
  ifNull(properties.browser_family, 'unknown') as browser,
  count() as page_loads
from events
where event = 'marketing_landing_view' and {filters}
group by device, browser order by page_loads desc`,
          "-30d",
          { display: "table" },
        ),
      },
      {
        name: "Site page loads by source and referrer",
        description:
          "Site page loads by the visit's source bucket and the referring site, mapped to a fixed list of sites. A visit with no referrer, or from zk.money itself, has none.",
        query: trends([ev("marketing_landing_view", { label: "Page loads" })], {
          breakdown: ["source", "referrer"],
        }),
      },
    ],
  },
  {
    name: "Docs site",
    description:
      "docs.zk.money page views, reading depth, exits and searches (internal-docs/analytics/dashboards.md, Docs site). No identifier and no consent prompt: every panel counts events, never people.",
    insights: [
      {
        name: "Docs pages read",
        description: "Page views by page. Views, not readers.",
        query: trends([ev("docs_page_viewed", { label: "Page views" })], {
          breakdown: ["doc"],
        }),
      },
      {
        name: "Docs entries and exits by page",
        description:
          "Per page: views, first views of a tab (entries) and views with no next page in the tab (exits). A high exit share is where readers leave. Exits are an estimate at the start of the range. Do not filter the dashboard by doc: every view then counts as an exit.",
        query: hogql(
          `
select v.doc as doc,
  v.views as views,
  v.entries as entries,
  greatest(v.views - ifNull(m.moved_on, 0), 0) as exits,
  round(greatest(v.views - ifNull(m.moved_on, 0), 0) / v.views, 3) as exit_share
from (
  select properties.doc as doc, count() as views, countIf(properties.from_doc is null) as entries
  from events
  where event = 'docs_page_viewed' and {filters}
  group by doc
) v
left join (
  select properties.from_doc as doc, count() as moved_on
  from events
  where event = 'docs_page_viewed' and properties.from_doc is not null and {filters}
  group by doc
) m on m.doc = v.doc
order by exits desc`,
          "-30d",
          { display: "table" },
        ),
      },
      {
        name: "Docs reading depth",
        description: "Page views that showed 25, 50, 75 and 100 percent of the page.",
        query: trends([ev("docs_page_depth", { label: "Views that reached the depth" })], {
          breakdown: ["depth"],
        }),
      },
      {
        name: "Docs pages read to the end",
        description: "Page views that showed the end of the page, by page.",
        query: trends(
          [
            ev("docs_page_depth", {
              filters: [where("depth", "100")],
              label: "Views that reached the end",
            }),
          ],
          { breakdown: ["doc"] },
        ),
      },
      {
        name: "Docs searches by result",
        description:
          "Searches by whether the site search found anything. The words stay in the API's database.",
        query: trends([ev("docs_searched", { label: "Searches" })], {
          breakdown: ["found"],
        }),
      },
      {
        name: "Docs searches by page",
        description: "Searches by the page the reader searched from.",
        query: trends([ev("docs_searched", { label: "Searches" })], {
          breakdown: ["doc"],
        }),
      },
      {
        name: "Docs pages opened from search",
        description: "Page views opened from a search result, by page.",
        query: trends(
          [
            ev("docs_page_viewed", {
              filters: [where("from_search", true)],
              label: "Views from search",
            }),
          ],
          { breakdown: ["doc"] },
        ),
      },
    ],
  },
  {
    name: "2026 Wrapped",
    description:
      "The 2026 Wrapped pill on Accounts and its video (internal-docs/analytics/dashboards.md §12). Consenting devices only.",
    insights: [
      {
        name: "Wrapped funnel",
        description:
          "Devices that saw the pill, opened the video, watched it to the end and tapped Share on X, within 14 days. It counts the tap, not the post.",
        query: funnel([
          ev("wrapped_shown", { label: "Pill shown" }),
          ev("wrapped_opened", { label: "Opened" }),
          ev("wrapped_watched", { label: "Watched to the end", filters: [where("depth", "100")] }),
          ev("wrapped_shared", { label: "Shared on X" }),
        ]),
      },
      {
        name: "Wrapped by day",
        description:
          "Devices a day that saw the pill, opened the video, played at least a quarter of it, tapped Share on X, dismissed the pill or saw the video fail to load.",
        query: trends([
          ev("wrapped_shown", { math: "dau", label: "Pill shown" }),
          ev("wrapped_opened", { math: "dau", label: "Opened" }),
          ev("wrapped_watched", { math: "dau", label: "Watched" }),
          ev("wrapped_shared", { math: "dau", label: "Shared on X" }),
          ev("wrapped_dismissed", { math: "dau", label: "Dismissed" }),
          ev("wrapped_failed", { math: "dau", label: "Failed to load" }),
        ]),
      },
      {
        name: "How far people watch",
        description:
          "Openings of the video that played 25, 50, 75 and 100 percent of it. Each opening sends each depth once.",
        query: trends([ev("wrapped_watched", { label: "Openings that reached the depth" })], {
          breakdown: ["depth"],
        }),
      },
      {
        name: "Video load failures",
        description:
          "Failed video loads: 1 is the first load of an opening, 2+ a load after Try again.",
        query: trends([ev("wrapped_failed", { label: "Failed loads" })], {
          breakdown: ["attempt"],
        }),
      },
    ],
  },
]
