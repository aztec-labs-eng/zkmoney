/**
 * PostHog dashboards-as-code: every panel in docs/analytics/dashboards.md (wallet funnels) and its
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

export interface InsightSpec {
  name: string
  description: string
  query: Record<string, unknown>
}

export interface DashboardSpec {
  name: string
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
  "error_reported",
  // Wallet /events passthrough.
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
  "paylink_landing_view",
  // Campaign crossing + registration deposit (ULT-777).
  "admission_checked",
  "registration_terms_accepted",
  "registration_deposit_shown",
  "registration_deposit_funded",
  "registration_deposit_swept",
  "registration_lapsed",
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
])

/** Event properties referenced by seeded analytics and error-report panels. */
export const KNOWN_PROPS: ReadonlySet<string> = new Set([
  "report_id",
  "platform",
  "app_version",
  "title",
  "message",
  "diagnostic_detail",
  "context",
  "error_category",
  "error_type",
  "account",
  "action",
  "amount_bucket",
  "choice",
  "claim_status",
  "code",
  "custody_to_confirmed_ms",
  "deposit_intent",
  "duration_ms",
  "enclave_ms",
  "entry",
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
  "page",
  "path",
  "phase",
  "pooled",
  "prev_stage_ms",
  "proving_ms",
  "reason",
  "referred",
  "simulation_ms",
  "since_confirm_ms",
  "source",
  "stage",
  "status",
  "surface",
  "sync_ms",
  "ticket",
  "time_to_claim",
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
  "route",
  "prompts",
  "attempt",
  "elapsed",
  "device_class",
  "os",
  "os_major",
  "browser",
  "browser_major",
  "export_version",
])

/** `passkey_ceremony` prop values (and platforms) that seeded HogQL quotes. */
export const KNOWN_VALUES: ReadonlySet<string> = new Set([
  "web",
  "web-signup",
  "campaign-web",
  "create",
  "sign_in",
  "approve_tx",
  "succeeded",
  "cancelled",
  "refused",
  "failed",
  "abandoned",
  "phone_unreachable",
  "icloud_keychain",
  "google_password_manager",
  "chrome_profile",
  "windows_hello",
  "1password",
  "bitwarden",
  "nordpass",
  "dashlane",
  "proton_pass",
  "samsung_pass",
  "yubikey",
  "not_reported",
  "other",
  "unknown",
  "yes",
  "laptop",
  "1",
  "2+",
  "same_device",
  "phone_qr",
  "security_key",
  "under_1s",
  "1_10s",
  "10_60s",
  "over_60s",
])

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
  campaign_landing_view: [...PING_ENVELOPE, "source", "page"],
  campaign_name_checked: [...PING_ENVELOPE, "status"],
  campaign_reserve_attempted: [...PING_ENVELOPE, "attempt"],
  campaign_reserve_started: [...PING_ENVELOPE, "attempt"],
  campaign_reserved: [...PING_ENVELOPE, "attempt", "fee_waived"],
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
  operator: "exact"
  type: "event"
}

const where = (key: string, ...value: (string | boolean)[]): PropFilter => ({
  key,
  value,
  operator: "exact",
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

const trends = (
  series: Record<string, unknown>[],
  opts: TrendsOpts = {},
): Record<string, unknown> => ({
  kind: "InsightVizNode",
  source: {
    kind: "TrendsQuery",
    series,
    interval: opts.interval ?? "day",
    dateRange: { date_from: opts.dateFrom ?? "-30d", date_to: null },
    ...(opts.formula ? { trendsFilter: { formula: opts.formula } } : {}),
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
      totalIntervals: 11,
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

export const ERROR_REPORT_DASHBOARD: DashboardSpec = {
  name: "Error reports",
  description:
    "Team diagnostics from submitted reports. Filter by date, platform, app_version or context. Raw free text is omitted. Refresh to see new deliveries; target freshness is two minutes without backlog.",
  insights: [
    {
      name: "Latest error reports",
      description:
        "Newest first, up to 200 reports. Open this insight to read title, message and diagnostic_detail in the table. Narrow the date or property filters to find older reports. report_id identifies one submission; it is not a person or analytics identity.",
      query: {
        kind: "DataTableNode",
        full: true,
        source: {
          kind: "HogQLQuery",
          filters: { dateRange: { date_from: "-7d", date_to: null } },
          query: `select distinct timestamp, properties.report_id as report_id,
  properties.platform as platform, properties.app_version as app_version, properties.context as context,
  properties.error_category as category, properties.title as title, properties.message as message,
  properties.diagnostic_detail as diagnostic_detail
from events where event = 'error_reported' and {filters}
order by timestamp desc, report_id desc limit 200`,
        },
      },
    },
    {
      name: "Error reports per day",
      description:
        "Unique submitted reports per day. Counts remain stable while PostHog merges delivery retries. Dashboard date and property filters apply.",
      query: {
        display: "ActionsLineGraph",
        chartSettings: { xAxis: { column: "day" }, yAxis: [{ column: "reports" }] },
        ...hogql(
          `select toStartOfDay(timestamp) as day, count(distinct properties.report_id) as reports
from events where event = 'error_reported' and {filters}
group by day order by day`,
          "-30d",
        ),
      },
    },
    {
      name: "Common reported error categories",
      description:
        "Unique reports grouped by sanitized category and error type. Unknown means the export policy did not recognize the diagnostic content.",
      query: {
        kind: "DataTableNode",
        source: {
          kind: "HogQLQuery",
          filters: { dateRange: { date_from: "-30d", date_to: null } },
          query: `select properties.error_category as category, properties.error_type as error_type,
  count(distinct properties.report_id) as reports
from events where event = 'error_reported' and {filters}
group by category, error_type order by reports desc`,
        },
      },
    },
  ],
}

export const DASHBOARDS: DashboardSpec[] = [
  ERROR_REPORT_DASHBOARD,
  {
    name: "Onboarding",
    description:
      "Wallet onboarding funnel and its branches (docs/analytics/dashboards.md §1). Real per-device funnels: distinct_id is the wallet's persistent anonymous device id. Consent is asked at the end of signup and earlier events are never sent, so the step panels cover only browsers that had opted in before that signup; a first signup is seen from wallet_entered on.",
    insights: [
      {
        name: "Onboarding funnel",
        description:
          "Browsers that had opted in before this signup only: a first signup is asked at its end, so none of its steps are sent and it is not drop-off here. The spine is what every completion emits (nameless entries skip the handle check and tag events). `named` splits tag-claiming completions from nameless wallets.",
        query: funnel(
          [ev("onboarding_started"), ev("onboarding_account_created"), ev("onboarding_completed")],
          { breakdown: "named" },
        ),
      },
      {
        name: "Entry cohorts (campaign crossing)",
        description:
          "Finished signups entering the wallet with analytics on (wallet_entered), by campaign hand-off, shared claim link or direct arrival. entry=campaign comes from the hand-off's constant src=campaign label — a cohort split, never per-user. Signups that declined consent are not counted.",
        query: trends([ev("wallet_entered")], { breakdown: ["entry"] }),
      },
      {
        name: "Campaign-to-first-payment funnel",
        description:
          "Campaign signups entering the wallet with analytics on (wallet_entered, entry=campaign) to their first send. Per-device via the persistent device id; 30-day window since the first payment can lag the signup.",
        query: funnel(
          [ev("wallet_entered", { filters: [where("entry", "campaign")] }), ev("send_submitted")],
          { windowDays: 30 },
        ),
      },
      {
        name: "Admission outcomes",
        description:
          "How often a verify admits vs bounces, and where. `gate` rows are the WalletGate bounce, which runs no verify and reports outcome=unknown.",
        query: trends([ev("admission_checked")], { breakdown: ["outcome", "surface"] }),
      },
      {
        name: "Paid vs free completions",
        description:
          "The free-window cohort vs paying users, on completions. Browsers that had opted in before this signup only; a first signup's completion precedes its consent answer and is never sent.",
        query: trends([ev("onboarding_completed")], { breakdown: ["fee_waived"] }),
      },
      {
        name: "Handle checks",
        description:
          "Availability check on the invite step (reserved vs claimed). Not a spine step: nameless and hand-off entries never run it.",
        query: trends([ev("onboarding_handle_checked")], { breakdown: ["claim_status"] }),
      },
      {
        name: "Tag branch",
        description:
          "Named completions whose claim was confirmed during signup. A claim the bundler still held completes through onboarding_tag_custody instead, so it shows as step-2 drop-off here and as a completion in the custody path panel. Browsers that had opted in before this signup only.",
        query: funnel([
          ev("onboarding_account_created"),
          ev("onboarding_tag_claimed"),
          ev("onboarding_completed", { filters: [where("named", true)] }),
        ]),
      },
      {
        name: "Tag branch (custody path)",
        description:
          "Named completions whose claim was still with the bundler: the optimistic path the Tag branch funnel cannot hold in its middle step. The confirmation lands later as onboarding_tag_claimed. Browsers that had opted in before this signup only.",
        query: funnel([
          ev("onboarding_account_created"),
          ev("onboarding_tag_custody"),
          ev("onboarding_completed", { filters: [where("named", true)] }),
        ]),
      },
      {
        name: "Oxide stage laps",
        description: "Average lap per oxide stage (derive / claim / broadcast).",
        query: trends(
          [ev("onboarding_oxide_stage", { math: "avg", mathProperty: "prev_stage_ms" })],
          {
            breakdown: ["stage"],
          },
        ),
      },
      {
        name: "Onboarding failures",
        description:
          "action_failed filtered to the onboarding/entry action names (`enter` is the returning-user passkey entry).",
        query: trends(
          [ev("action_failed", { filters: [where("action", ...ONBOARDING_FAILURE_ACTIONS)] })],
          { breakdown: ["code"] },
        ),
      },
      {
        name: "Tag custody → confirmed lag",
        description: "Average custody_to_confirmed_ms on claims.",
        query: trends([
          ev("onboarding_tag_claimed", { math: "avg", mathProperty: "custody_to_confirmed_ms" }),
        ]),
      },
      {
        name: "Find my passkey by tag",
        description:
          "Lookups that found the tag's passkey (resolved) beside the ones that did not, by failure code. Sign-in happens on the enter screen, so only browsers that already opted in report.",
        query: trends(
          [
            ev("passkey_by_tag_lookup_resolved", { label: "resolved" }),
            ev("action_failed", { filters: [where("action", "enter:by-tag")], label: "failed" }),
          ],
          { breakdown: ["code"] },
        ),
      },
    ],
  },
  {
    name: "Registration deposit (deposit-to-skip)",
    description:
      "The campaign's paid admission path, between onboarding_account_created and onboarding_tag_claimed (docs/analytics/dashboards.md §1b). No event carries an address or amount; the shown/funded/swept laps latch per registration. Consent is asked at the end of signup, so a first signup's terms and deposit are not sent (a sweep landing after the answer can be): read the funnel as browsers that had opted in before it.",
    insights: [
      {
        name: "Deposit-to-skip funnel",
        description:
          "Terms decision through the sweep; shown→funded is the drop-off that decides deposit-to-skip revenue.",
        query: funnel([
          ev("registration_terms_accepted"),
          ev("registration_deposit_shown"),
          ev("registration_deposit_funded"),
          ev("registration_deposit_swept"),
        ]),
      },
      {
        name: "Deposit intent at terms",
        description: "Who chooses the deposit at the fork; fee_waived is the hand-off hint.",
        query: trends([ev("registration_terms_accepted")], {
          breakdown: ["deposit_intent", "fee_waived"],
        }),
      },
      {
        name: "Funding lap",
        description:
          "duration_ms on funded = shown→funded; on swept = funded→swept (the relayer-latency ops lap).",
        query: trends([
          ev("registration_deposit_funded", { math: "avg", mathProperty: "duration_ms" }),
          ev("registration_deposit_swept", { math: "avg", mathProperty: "duration_ms" }),
        ]),
      },
      {
        name: "Lapsed reservations",
        description: "Reservations that hit their deadline unfunded, by how far they got.",
        query: trends([ev("registration_lapsed")], { breakdown: ["phase"] }),
      },
      {
        name: "Registration failures",
        description: "Includes reservation_lapsed, deposit_below_minimum, admission_unreachable.",
        query: trends(
          [
            ev("action_failed", {
              filters: [where("action", "registration_deposit", "admission_check")],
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
      "Contact send + pay-a-request (docs/analytics/dashboards.md §2). request_created fires on the requester's device while open/pay/decline fire on the payer's, so cross-device joins are rates, not funnels.",
    insights: [
      {
        name: "Contact-send funnel",
        description:
          "send_submitted filtered fulfills_request=false — fulfilling sends enter via request_opened and never emit steps 1–2.",
        query: funnel([
          ev("send_contact_selected"),
          ev("send_amount_confirmed"),
          ev("send_submitted", { filters: [where("fulfills_request", false)] }),
        ]),
      },
      {
        name: "Send duration",
        description: "confirm→mine duration; all sends, fulfilling included.",
        query: trends([
          ev("send_submitted", { math: "median", mathProperty: "duration_ms" }),
          ev("send_submitted", { math: "p90", mathProperty: "duration_ms" }),
        ]),
      },
      {
        name: "Send volume by bucket",
        description: "Sends by amount bucket (ranges only — exact amounts never leave the device).",
        query: trends([ev("send_submitted")], { breakdown: ["amount_bucket"] }),
      },
      {
        name: "Request creation",
        description:
          "Separate panel: created fires requester-side, so a distinct_id funnel cannot join it to pays.",
        query: trends([ev("request_created")], { breakdown: ["source"] }),
      },
      {
        name: "Pay-a-request funnel (payer side)",
        description: "Contact requests vs request links.",
        query: funnel([ev("request_opened"), ev("request_paid")], { breakdown: "source" }),
      },
      {
        name: "Decline rate",
        description: "declined / (paid + declined) per week.",
        query: hogql(`
select toStartOfWeek(timestamp) as week,
  countIf(event = 'request_declined') as declined,
  countIf(event = 'request_paid') as paid,
  round(declined / nullIf(declined + paid, 0), 3) as decline_rate
from events
where event in ('request_declined', 'request_paid') and timestamp > now() - interval 90 day
group by week order by week desc`),
      },
      {
        name: "Created→paid rate",
        description: "Weekly paid / created — a cross-device rate, not a per-request join.",
        query: hogql(`
select toStartOfWeek(timestamp) as week,
  countIf(event = 'request_created') as created,
  countIf(event = 'request_paid') as paid,
  round(paid / nullIf(created, 0), 3) as created_to_paid
from events
where event in ('request_created', 'request_paid') and timestamp > now() - interval 90 day
group by week order by week desc`),
      },
      {
        name: "Send failures",
        description: "action_failed for contact:send / contact:request.",
        query: trends(
          [ev("action_failed", { filters: [where("action", "contact:send", "contact:request")] })],
          { breakdown: ["code"] },
        ),
      },
    ],
  },
  {
    name: "Withdraw",
    description: "Atlatl withdrawal funnel (docs/analytics/dashboards.md §3).",
    insights: [
      {
        name: "Withdraw funnel",
        description: "Open through L1 finalization.",
        query: funnel([
          ev("withdraw_opened"),
          ev("withdraw_confirmed"),
          ev("withdraw_submitted"),
          ev("withdraw_finalization_ready"),
          ev("withdraw_finalized"),
        ]),
      },
      {
        name: "Ready lag",
        description: "L2 confirm → L1 leg finalizable.",
        query: trends([
          ev("withdraw_finalization_ready", { math: "median", mathProperty: "since_confirm_ms" }),
          ev("withdraw_finalization_ready", { math: "p90", mathProperty: "since_confirm_ms" }),
        ]),
      },
      {
        name: "L1 wait distribution",
        description: "Wait on the L1 leg.",
        query: trends([
          ev("withdraw_finalized", { math: "median", mathProperty: "l1_wait_ms" }),
          ev("withdraw_finalized", { math: "p90", mathProperty: "l1_wait_ms" }),
        ]),
      },
      {
        name: "Self-finalize share",
        description: "Self-finalized / finalized per week.",
        query: hogql(`
select toStartOfWeek(timestamp) as week,
  countIf(event = 'withdrawal_self_finalized') as self_finalized,
  countIf(event = 'withdraw_finalized') as finalized,
  round(self_finalized / nullIf(finalized, 0), 3) as self_finalize_share
from events
where event in ('withdrawal_self_finalized', 'withdraw_finalized')
  and timestamp > now() - interval 90 day
group by week order by week desc`),
      },
      {
        name: "Withdraw failures",
        description: "action_failed for withdraw:submit.",
        query: trends([ev("action_failed", { filters: [where("action", "withdraw:submit")] })], {
          breakdown: ["code"],
        }),
      },
      {
        name: "Swap exit outcome",
        description:
          "A swap-on-withdraw whose route stalled, by how it ended: the user ran the swap (executed) or took the funds back as DAI (recovered). reason: unswappable = the route can never fill, stuck = it still could.",
        query: trends([ev("withdrawal_swap_executed"), ev("withdrawal_swap_recovered")], {
          breakdown: ["reason"],
        }),
      },
      {
        name: "Swap exit failures",
        description: "action_failed for the two swap exits.",
        query: trends(
          [
            ev("action_failed", {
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
      "SIPA deposit funnel (docs/analytics/dashboards.md §4). The spine is agnostic to where the address came from; resolve/publish events time only the Generate fallback.",
    insights: [
      {
        name: "Deposit funnel",
        description: "Display → funded → swept.",
        query: funnel([
          ev("deposit_sheet_opened"),
          ev("deposit_address_shown"),
          ev("deposit_funded"),
          ev("deposit_swept"),
        ]),
      },
      {
        name: "Address source — pool vs generate",
        description: "pooled on deposit_address_shown: pool hit vs the Generate fallback.",
        query: trends([ev("deposit_address_shown")], { breakdown: ["pooled"] }),
      },
      {
        name: "Address source — funding path",
        description:
          "funding on deposit_funded: connected-wallet send vs external transfer caught by the funding poll.",
        query: trends([ev("deposit_funded")], { breakdown: ["funding"] }),
      },
      {
        name: "Generate fallback",
        description:
          "The empty-pool path only — a Generate click, or the connected-wallet CTA when no address exists yet.",
        query: funnel([
          ev("address_resolve_started"),
          ev("address_resolve_succeeded"),
          ev("address_published"),
        ]),
      },
      {
        name: "Resolve stage laps",
        description: "Average lap per resolve stage.",
        query: trends(
          [ev("deposit_resolve_stage", { math: "avg", mathProperty: "prev_stage_ms" })],
          {
            breakdown: ["stage"],
          },
        ),
      },
      {
        name: "Publish latency",
        description: "Address publish duration.",
        query: trends([
          ev("address_published", { math: "median", mathProperty: "duration_ms" }),
          ev("address_published", { math: "p90", mathProperty: "duration_ms" }),
        ]),
      },
      {
        name: "Resolve/publish failures",
        description: "Failures on the Generate fallback path.",
        query: trends([ev("address_resolve_failed"), ev("address_publish_failed")]),
      },
      {
        name: "Recovery + self-sweep",
        description:
          "reason: registration = manual registration sweep, stuck = plain deposit, unsweepable = relayer can never sweep it.",
        query: trends([ev("deposit_recovered"), ev("deposit_self_swept")], {
          breakdown: ["reason"],
        }),
      },
    ],
  },
  {
    name: "Paylink",
    description:
      "Two streams never joined (docs/analytics/dashboards.md §5): paylink_funnel, the ~24h-delayed copy under an HMAC'd link id, dated to its UTC day and carrying no platform (a Today or platform=web filter hides it), and the realtime device events. Both need the browser's analytics consent. Precision numbers live in the Postgres k=5 views.",
    insights: [
      {
        name: "Lifecycle funnel (degraded)",
        description:
          "Per link: opened → claimed (the escrow spent on L2 by a wallet claim or a claim to Ethereum). Each step is sent only by a browser that had opted in, so a first-time visitor's open, and a claim made without consent, are missing, not drop-off. Day-truncated timestamps, so the window is wide.",
        query: funnel(
          [
            ev("paylink_funnel", { filters: [where("stage", "link_opened")] }),
            ev("paylink_funnel", { filters: [where("stage", "claimed")] }),
          ],
          { windowDays: 30 },
        ),
      },
      {
        name: "Paylinks created (degraded)",
        description:
          "Links created per day, counted once per link, from creators who opted in. Creation precedes the open → claim funnel.",
        query: trends([paylinkStage("created")]),
      },
      {
        name: "Refunded links (degraded)",
        description:
          "Links the creator took back, cancelled in the refund window or reclaimed after expiry, counted once per link per week.",
        query: trends([paylinkStage("refunded")], { interval: "week", dateFrom: "-90d" }),
      },
      {
        name: "Time-to-claim buckets",
        description:
          "Created → claimed, not opened → claimed, from server-computed hour-resolution deltas. A claim whose creation was never observed carries no bucket; out_of_order marks negative deltas.",
        query: trends([ev("paylink_funnel", { filters: [where("stage", "claimed")] })], {
          breakdown: ["time_to_claim"],
        }),
      },
      {
        name: "Create per-step funnel",
        description:
          "Realtime device events. Ends at the create click, not a created link: the link exists only in the separate paylink_funnel stream, which is never joined to a device.",
        query: funnel([
          ev("paylink_create_opened"),
          ev("paylink_create_amount_confirmed"),
          ev("paylink_create_submitted"),
        ]),
      },
      {
        name: "Create clicks vs created links",
        description:
          "Weekly counts from the two unjoined streams: create clicks (retries count again) beside created links. A rate, not a per-link join; the latest days of created links arrive ~24–48h late.",
        query: trends(
          [
            ev("paylink_create_submitted", { label: "create clicks" }),
            paylinkStage("created", "created links"),
          ],
          { interval: "week", dateFrom: "-90d" },
        ),
      },
      {
        name: "Visitor route split",
        description:
          "A visitor without an account on a link with a cash-out voucher: receive to zk.money (account) or claim to Ethereum. ticket: whether the network offered to pay their registration (unset while that was still unknown). The visitor has not been asked for consent, so only browsers that opted in earlier report.",
        query: trends([ev("paylink_visitor_chose")], { breakdown: ["choice", "ticket"] }),
      },
      {
        name: "Ticket signups paused",
        description:
          "Signups that started on a link's ticket and went on without it because the network paused tickets; the link stays for an ordinary claim. Only browsers that opted in before signup report.",
        query: trends([ev("paylink_ticket_paused")], { interval: "week", dateFrom: "-90d" }),
      },
      {
        name: "Landing page views (request and legacy claim links)",
        description:
          "paylink-web's identifier-free beacon. /request is payment requests; /claim is only older paylinks shared through the landing page. Current paylinks open at the wallet's /link and never pass here, so this is no denominator for paylink opens.",
        query: trends([ev("paylink_landing_view")], { breakdown: ["path"] }),
      },
      {
        name: "Paylink failures",
        description:
          "Operational failures per paylink action: create, claim, claim to Ethereum, reclaim, cancel and ticket settlement. A user cancellation is not a failure (see Proving health); error_reported counts reports people submit, not failures.",
        query: trends(
          [
            ev("action_failed", {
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
      "Cross-flow activation spine (docs/analytics/dashboards.md §6): does a device reach funding and a first send, and how fast. Real per-device reads over the persistent anonymous device id, from browsers that opted in. A new wallet is first seen at wallet_entered, when its signup ends with consent; its signup and first boot were never sent.",
    insights: [
      {
        name: "Session funnel",
        description:
          "Boot → deposit → payment per device. 30-day window — funding and the first send can lag the boot by days. A new wallet's first boot precedes its consent, so its first session starts at a later boot; the New wallet activation funnel follows new wallets from their entry.",
        query: funnel([ev("pxe_boot_completed"), ev("deposit_swept"), ev("send_submitted")], {
          windowDays: 30,
        }),
      },
      {
        name: "New wallet activation funnel",
        description:
          "Signups entering the wallet with analytics on (wallet_entered) → a swept deposit → a first send, per device, 30-day window. Nothing from before the entry was sent.",
        query: funnel([ev("wallet_entered"), ev("deposit_swept"), ev("send_submitted")], {
          windowDays: 30,
        }),
      },
      {
        name: "First-send share",
        description:
          "Devices that booted that week whose first-ever send also lands that week, as a share of that week's booted devices. Numerator is a subset of the denominator by construction.",
        query: hogql(`
select b.week as week,
  uniq(b.distinct_id) as active_devices,
  uniqIf(b.distinct_id, f.first_week = b.week) as first_senders,
  round(uniqIf(b.distinct_id, f.first_week = b.week) / nullIf(uniq(b.distinct_id), 0), 3) as first_send_share
from (
  select distinct toStartOfWeek(timestamp) as week, distinct_id
  from events
  where event = 'pxe_boot_completed' and timestamp > now() - interval 90 day
) b
left join (
  select distinct_id, toStartOfWeek(min(timestamp)) as first_week
  from events
  where event = 'send_submitted'
  group by distinct_id
) f on f.distinct_id = b.distinct_id
group by b.week
order by week desc`),
      },
      {
        name: "Time-to-first-funding",
        description:
          "Per device, first wallet_entered (a signup ending with consent; web has no install) to first deposit_funded, with the swept lap alongside. Hours; a device funded before it entered is excluded, since its signup-time funding was never sent.",
        query: hogql(`
select toStartOfWeek(f.at) as week,
  count() as newly_funded_devices,
  round(median(toUnixTimestamp(f.at) - toUnixTimestamp(o.at)) / 3600, 1) as onboard_to_funded_p50_hours,
  round(quantile(0.9)(toUnixTimestamp(f.at) - toUnixTimestamp(o.at)) / 3600, 1) as onboard_to_funded_p90_hours,
  round(medianIf(toUnixTimestamp(s.at) - toUnixTimestamp(o.at), s.at >= o.at) / 3600, 1) as onboard_to_swept_p50_hours,
  round(quantileIf(0.9)(toUnixTimestamp(s.at) - toUnixTimestamp(o.at), s.at >= o.at) / 3600, 1) as onboard_to_swept_p90_hours
from (
  select distinct_id, min(timestamp) as at
  from events where event = 'deposit_funded' group by distinct_id
) f
join (
  select distinct_id, min(timestamp) as at
  from events where event = 'wallet_entered' group by distinct_id
) o on o.distinct_id = f.distinct_id
left join (
  select distinct_id, min(timestamp) as at
  from events where event = 'deposit_swept' group by distinct_id
) s on s.distinct_id = f.distinct_id
where f.at >= o.at and f.at > now() - interval 90 day
group by week
order by week desc`),
      },
      {
        name: "First-receive approximation",
        description:
          "Devices that booted that week whose first-ever deposit_swept also lands that week, as a share of that week's booted devices. An approximation on purpose: no dedicated first-receive event exists, and incoming payments are invisible on the recipient device by design.",
        query: hogql(`
select b.week as week,
  uniq(b.distinct_id) as active_devices,
  uniqIf(b.distinct_id, f.first_week = b.week) as first_receivers,
  round(uniqIf(b.distinct_id, f.first_week = b.week) / nullIf(uniq(b.distinct_id), 0), 3) as first_receive_share
from (
  select distinct toStartOfWeek(timestamp) as week, distinct_id
  from events
  where event = 'pxe_boot_completed' and timestamp > now() - interval 90 day
) b
left join (
  select distinct_id, toStartOfWeek(min(timestamp)) as first_week
  from events
  where event = 'deposit_swept'
  group by distinct_id
) f on f.distinct_id = b.distinct_id
group by b.week
order by week desc`),
      },
    ],
  },
  {
    name: "Cross-cutting",
    description:
      "Health panels spanning every flow (docs/analytics/dashboards.md, cross-cutting) — pin these to the flow dashboards.",
    insights: [
      {
        name: "Proving health",
        description:
          "Cancellation or page exit before background handoff, and leave prompts over a running proof; stage is coarse and can include signing. Success baseline from tx_timing status.",
        query: trends(
          [
            ev("proving_cancelled"),
            ev("proving_abandoned"),
            ev("proving_leave_prompted"),
            ev("retry_clicked"),
          ],
          {
            breakdown: ["flow", "stage"],
          },
        ),
      },
      {
        name: "Tx phase durations",
        description: "Median per phase, broken down by flow.",
        query: trends(
          [
            ev("tx_timing", { math: "median", mathProperty: "sync_ms" }),
            ev("tx_timing", { math: "median", mathProperty: "simulation_ms" }),
            ev("tx_timing", { math: "median", mathProperty: "enclave_ms" }),
            ev("tx_timing", { math: "median", mathProperty: "user_witgen_ms" }),
            ev("tx_timing", { math: "median", mathProperty: "kernel_witgen_ms" }),
            ev("tx_timing", { math: "median", mathProperty: "proving_ms" }),
          ],
          { breakdown: ["flow"] },
        ),
      },
      {
        name: "Error rate by FailureCode",
        description: "All action_failed by closed failure code.",
        query: trends([ev("action_failed")], { breakdown: ["code"] }),
      },
      {
        name: "Screening blocks",
        description: "screening_blocked by flow.",
        query: trends([ev("screening_blocked")], { breakdown: ["flow"] }),
      },
      {
        name: "Retention / repeat use",
        description:
          "Recurring retention on pxe_boot_completed (fires every wallet boot); the persistent device id makes D1/D7/D30 computable.",
        query: retention("pxe_boot_completed"),
      },
      {
        name: "Viewport split",
        description: "Coarse viewport bucket carried on every wallet event.",
        query: trends([ev(null)], { breakdown: ["viewport"] }),
      },
      {
        name: "PXE boot health",
        description: "Boots completed vs failed.",
        query: trends([ev("pxe_boot_completed"), ev("pxe_boot_failed")]),
      },
    ],
  },
  {
    name: "Campaign — waitlist funnel",
    description:
      "Identifier-free pings from launch-campaign-web. Every ping forwards under one shared distinct_id, so panels count events, never people or per-person paths; a reload counts again. Wallet outcomes are on the Onboarding and Registration deposit dashboards, from browsers with analytics consent only. Companion doc: docs/analytics/campaign-dashboards.md §6.",
    insights: [
      {
        name: "Waitlist funnel",
        description:
          "Day counts, not people. An attempt is a Continue or a Try again; attempt_success = reserved / attempts, device-check losses included. ceremony_success = reserved / ceremonies continues the old reserve conversion: pass ≥ 70%, review < 50%; a reserve-only retry counts in its numerator without a ceremony. first_attempts: the first attempt of a page load.",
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
        description: "Acquisition mix at the top of the funnel; page splits landing vs invite.",
        query: trends([ev("campaign_landing_view")], { breakdown: ["source", "page"] }),
      },
      {
        name: "Reserve failures",
        description:
          "How attempts end without a reservation: taken, blocked, passkey_cancelled, passkey_refused, passkey_phone_unreachable (device check), preflight_cancelled, retry. completion_failed follows a reservation and is no attempt outcome. Before attempts were counted, retry also held passkey refusals and completion failures.",
        query: trends([ev("campaign_reserve_failed")], { breakdown: ["code"] }),
      },
      {
        name: "Name-check verdicts",
        description: "How often the first pick is already taken/blocked.",
        query: trends([ev("campaign_name_checked")], { breakdown: ["status"] }),
      },
      {
        name: "Fee quote at reservation",
        description:
          "fee_waived is the fee quote when the tag was reserved, before a tag can be earned. It is not whether the person later earned the tag or paid: see Tags earned by route and Claim hand-offs by route. An earned tag still needs the activation deposit.",
        query: trends([ev("campaign_reserved")], { breakdown: ["fee_waived"] }),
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
          "Clicks that send a reserved tag to the wallet's claim wizard, per screen. Each click counts. The legacy series is the Granted Launch app click sent by builds before the hand-off event; it has no other screen. For the cross-app read, compare with the wallet's Entry cohorts panel (wallet_entered · entry=campaign, consenting signups only); the two are not joined.",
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
          "Claim hand-off clicks by the route they carry: earned_tag (fee waived) or standard (tag bought with the deposit). Intent at the click, not payment; both routes owe the activation deposit. Deposits are on the Registration deposit dashboard, from browsers with analytics consent only.",
        query: trends([ev("campaign_wallet_handoff", { filters: [where("account", "new")] })], {
          breakdown: ["kind"],
        }),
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
        query: trends([ev("campaign_wallet_handoff", { filters: [where("transport", "plain")] })], {
          breakdown: ["plain_reason"],
        }),
      },
      {
        name: "Hand-off receipt rejections",
        description:
          "Wallet page loads that refused a sealed hand-off, by reason; each falls back to a passkey prompt. Anonymous and pre-consent, dated to the hour it arrived in.",
        query: trends([ev("handoff_received", { filters: [where("receipt", "rejected")] })], {
          breakdown: ["rejection"],
        }),
      },
      {
        name: "Tag switches by screen",
        description:
          "Pick a different tag clicks, by screen: the user signs out to start over. An intentional restart, neither a departure to the wallet nor a failure. Screen and attempt counters still count per page load, so a switch never makes a second first attempt.",
        query: trends([ev("campaign_tag_switch_clicked")], { breakdown: ["screen"] }),
      },
    ],
  },
  {
    name: "Campaign — queue mechanics",
    description:
      "Facts forwarded from campaign Postgres: day-truncated, one constant distinct_id, closed props. Counts, not people; per-user questions belong in Postgres. Facts carry no platform, so a platform filter hides them. Earned tags, paid entries and operator grants are separate routes. Companion doc: docs/analytics/campaign-dashboards.md §7.",
    insights: [
      {
        name: "Signups/day vs targets",
        description:
          "Campaign accounts created per day, by channel: before the tag is reserved, not a completed wallet signup. Target ~20,000 by campaign end; review if cumulative pace stays under the 7,804 floor for 3 consecutive days.",
        query: trends([ev("campaign_signup")], { breakdown: ["source"], dateFrom: "-60d" }),
      },
      {
        name: "Referred share",
        description: "Invite-attributed vs organic account creations.",
        query: trends([ev("campaign_signup")], { breakdown: ["referred"], dateFrom: "-60d" }),
      },
      {
        name: "Referral conversion",
        description:
          "Invite link visits (requests, not people) and the account creations they are credited with, per day. Neither fact carries a property, so a property filter empties the panel.",
        query: hogql(
          `
select toStartOfDay(timestamp) as day,
  countIf(event = 'campaign_invite_visited') as visited,
  countIf(event = 'campaign_invite_converted') as converted,
  round(converted / nullIf(visited, 0), 3) as visit_to_signup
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
          "Invited account creations and the credits they became: a credit is the invited friend's first reservation. Credits earn the inviter's tag at the free-tag threshold (Tags earned by route). Credit dates lag creation dates, so compare cumulatively.",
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
        name: "K-factor",
        description:
          "Invite-attributed account creations per account creation, per week: a same-week aggregate, not an inviter cohort. Both series are campaign_signup, so a source filter applies to both. The per-inviter figure is the Postgres query in the companion doc.",
        query: trends(
          [
            ev("campaign_signup", { filters: [where("referred", true)], label: "invited" }),
            ev("campaign_signup", { label: "all" }),
          ],
          { interval: "week", dateFrom: "-90d", formula: "A / B" },
        ),
      },
      {
        name: "Tags earned by route",
        description:
          "Tags earned, by the day the campaign first saw it: zkmoney = past-user proof, invites = credited referrals reached the free-tag threshold. Earned before the milestone existed: backfilled from the claim and referral rows. The activation deposit is still owed.",
        query: trends([ev("campaign_tag_earned")], { breakdown: ["camp"], dateFrom: "-60d" }),
      },
      {
        name: "Operator grants by lane",
        description:
          "Access an operator granted: grant = an operator batch, queue = a queue-front promotion. Earned tags and paid entries never write a grant. Grants made before lanes were stamped carry no lane.",
        query: trends([ev("campaign_access_granted")], { breakdown: ["lane"], dateFrom: "-60d" }),
      },
      {
        name: "Verification split",
        description:
          'past-zk-user vs aztec-sale, split by awarded; "both" needs the per-user Postgres query. The campaign offers only the past-user proof now; aztec-sale claims are historical.',
        query: trends([ev("campaign_eligibility_claimed")], {
          breakdown: ["category", "awarded"],
          dateFrom: "-60d",
        }),
      },
      {
        name: "Reward mix",
        description:
          "share-tag-on-x is client-asserted (soft) — self-reported until real share verification lands.",
        query: trends([ev("campaign_reward_awarded")], { breakdown: ["type"], dateFrom: "-60d" }),
      },
      {
        name: "Push funnel",
        description:
          "Push receipts per day. Delivered counts are self-reported by service workers: a missing delivery means unknown, not failed. Grouped by receipt day, not by broadcast.",
        query: hogql(
          `
select toStartOfDay(timestamp) as day,
  countIf(event = 'campaign_push_delivered') as delivered,
  countIf(event = 'campaign_push_clicked') as clicked,
  round(clicked / nullIf(delivered, 0), 3) as ctr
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
      "Passkey results from the launch campaign and the web wallet (passkey_ceremony), plus error reports by device (docs/analytics/dashboards.md §7). Counts are attempts, not people, and they sit on two different footings. campaign-web and web-signup carry no identifier and hour precision, and arrive in hourly batches once their hour has closed — web-signup is the wallet reporting a step its signup flow opened, whoever the person is and whatever they answered about analytics. web rows are everything else the wallet does and come only from browsers that opted in, carrying a per-browser id. Filter platform to separate the three. Rate panels hide groups under 5 events; that floor is display-only.",
    insights: [
      {
        name: "Passkey attempts, last 7 days",
        description:
          "Headline. passkey_ceremony events whose action showed at least one passkey request, both fronts.",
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
        name: "Passkey success rate, last 7 days",
        description:
          "Headline. Succeeded / actions that showed a passkey request, excluding abandoned (the page closed mid-action). Hidden under 5 actions. A cancel with reason prompt_closed covers a dismissal, a timeout and no eligible passkey alike.",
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
        name: "First passkey attempt success, last 7 days",
        description:
          "Headline and launch loss. Success share of attempt = 1: the first action in a page load that showed a passkey request. A reload counts again from 1. Hidden under 5 first attempts; the weekly line is below.",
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
        name: "Credentials created, last 7 days",
        description:
          "Headline. Actions whose passkey creation request was answered (credential_created = yes), whatever the action's final outcome. Both fronts. A creation made during signup reports on either front without a consent answer; a creation made anywhere else in the wallet reports only from a browser that agreed to analytics.",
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
          "Provider policy. Weekly share of campaign credentials created (credential_created = yes, any final outcome) by provider: the top four, other (the remaining named providers), not_reported and unknown. not_reported is an all-zero AAGUID that names no provider, so any reading of it is a hypothesis. Weeks under 5 creations are hidden; the complete table has both fronts.",
        query: creationShareWeekly("campaign-web"),
      },
      {
        name: "Wallet signup creation share by provider, weekly",
        description:
          "Provider policy. Weekly share of wallet signup credentials created (credential_created = yes) by provider: the wallet's own top four, other (the remaining named providers), not_reported and unknown. These rows carry no identifier and land at one whole UTC hour, so this counts creations, never people or sessions. Weeks under 5 creations are hidden; the complete table has both fronts.",
        query: creationShareWeekly("web-signup"),
      },
      {
        name: "Creation share by provider, complete",
        description:
          "Provider policy. Every provider's creations per week and front, including not_reported and unknown. Share is within that week and that front, so one front's volume never sets the other's denominator. A front's week under 5 creations is hidden — that hides one front's rows, not the week.",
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
        name: "Refusals by reason and provider",
        description:
          "Provider policy. Refused passkey actions by reason (rows) and provider (columns), both fronts. Provider is reported only on creation, so sign-in, unlock and approval refusals count under unknown.",
        query: hogql(
          `
select properties.reason as reason,
  count() as refusals,
  countIf(properties.provider = 'icloud_keychain') as icloud_keychain,
  countIf(properties.provider = 'google_password_manager') as google_password_manager,
  countIf(properties.provider = 'chrome_profile') as chrome_profile,
  countIf(properties.provider = 'windows_hello') as windows_hello,
  countIf(properties.provider = '1password') as \`1password\`,
  countIf(properties.provider = 'bitwarden') as bitwarden,
  countIf(properties.provider = 'nordpass') as nordpass,
  countIf(properties.provider = 'dashlane') as dashlane,
  countIf(properties.provider = 'proton_pass') as proton_pass,
  countIf(properties.provider = 'samsung_pass') as samsung_pass,
  countIf(properties.provider = 'yubikey') as yubikey,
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
          "Browser floors. phone_unreachable refusals as a share of laptop create and sign-in actions, per OS, browser and browser major, both fronts. A refusal before any request is sent once per page load. Browser families are as detected: Brave counts are incomplete and Brave majors are Chromium's. Groups under 5 actions are hidden.",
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
        name: "Laptop route share by browser",
        description:
          "Laptop routes. Share of laptop actions that showed a passkey request, by the route of the first answered request, per browser; each bar is 100%. Both fronts. unknown means no request was answered or the route evidence conflicted. Browsers under 5 actions are hidden.",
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
          "Laptop routes. Success, cancel, refusal and failure rates with counts per browser and route, over laptop actions that showed a passkey request (abandoned actions count in the denominator). Both fronts. Only in_app_cancel is certainly the user's choice: prompt_closed also covers a timeout and no eligible passkey. Groups under 5 actions are hidden.",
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
          "Breakage detection. Weekly success rate for the seven OS and browser pairs with the most actions: succeeded / actions that showed a passkey request, excluding abandoned. Both fronts. Families are as detected (Brave counts are incomplete). A pair's week under 5 actions is hidden; every pair is in the current-week table.",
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
          "Breakage detection. This week's success rate for every OS and browser pair, with counts; the same definition as the weekly line. Pairs under 5 actions are hidden.",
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
          "Launch loss. Campaign passkey actions per day by final outcome, including those that ended before any request (phone unreachable, cancelled while checking the phone). The campaign creates passkeys and no longer signs anyone in — it sends them to the wallet — so recent days are creations, and the sign-in filter is kept only for days before that change. Days under 5 actions are hidden.",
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
          "Launch loss. Weekly success share of attempt = 1, the first action in a page load that showed a passkey request; a reload counts again from 1. Both fronts. Weeks under 5 first attempts are hidden.",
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
          "Launch loss. Share of sign-ins that showed two or more passkey requests, over sign-ins that showed at least one. Sign-ins belong to the wallet now — the campaign sends people there — so this reads the wallet's, on both its footings, plus campaign sign-ins from before that change. Weeks under 5 sign-ins are hidden.",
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
          "Breakage detection. Actions with exactly one passkey request, per route and outcome, stacked by how long that request took. Limited to one request because route describes the first answered request and duration the last. Both fronts. Groups under 5 actions are hidden.",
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
        name: "Wallet approve_tx outcomes by flow",
        description:
          "Breakage detection. Wallet transaction approvals per flow, stacked by outcome. Only browsers that opted in to analytics report. Flows under 5 approvals are hidden.",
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
      {
        name: "Error reports by provider and browser",
        description:
          "Error-report triage. Unique reports per passkey provider and browser, from reports exported with device fields (export_version 2). Provider belongs to the credential the latest passkey request targeted, unknown when that is not known; browser families are as detected.",
        query: hogql(
          `
select properties.provider as provider, properties.browser as browser,
  count(distinct properties.report_id) as reports
from events
where event = 'error_reported' and toInt(properties.export_version) = 2 and {filters}
group by provider, browser
order by reports desc`,
          "-30d",
          { display: "table" },
        ),
      },
    ],
  },
]
