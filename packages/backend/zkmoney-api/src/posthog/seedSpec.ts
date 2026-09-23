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
  "action_failed",
  "screening_blocked",
  "send_contact_selected",
  "send_amount_confirmed",
  "send_submitted",
  "paylink_create_opened",
  "paylink_create_amount_confirmed",
  "paylink_create_submitted",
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
  // Campaign waitlist pings (ULT-774).
  "campaign_landing_view",
  "campaign_name_checked",
  "campaign_reserve_started",
  "campaign_reserved",
  "campaign_reserve_failed",
  "campaign_queue_viewed",
  "campaign_granted_seen",
  "campaign_launch_app_clicked",
  // Campaign forwarded facts (ULT-776).
  "campaign_signup",
  "campaign_access_granted",
  "campaign_reward_awarded",
  "campaign_eligibility_claimed",
  "campaign_invite_visited",
  "campaign_invite_converted",
  "campaign_invite_reserved",
  "campaign_push_delivered",
  "campaign_push_clicked",
  // Paylink degraded copy (synthetic event name, §2.3).
  "paylink_funnel",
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
  "action",
  "amount_bucket",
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
  "time_to_claim",
  "type",
  "user_witgen_ms",
  "viewport",
  "awarded",
  "category",
])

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
  math?: "total" | "avg" | "median" | "p90"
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
}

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

const hogql = (query: string, dateFrom?: string): Record<string, unknown> => ({
  kind: "DataVisualizationNode",
  source: {
    kind: "HogQLQuery",
    query: query.trim(),
    ...(dateFrom ? { filters: { dateRange: { date_from: dateFrom, date_to: null } } } : {}),
  },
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
      "Wallet onboarding funnel and its branches (docs/analytics/dashboards.md §1). Real per-device funnels: distinct_id is the wallet's persistent anonymous device id.",
    insights: [
      {
        name: "Onboarding funnel",
        description:
          "The spine is only what EVERY completion emits — handle check and tag events are branch steps (nameless entries skip both, passkey hand-offs skip the handle check). Breakdown `named` separates tag-claiming completions from nameless wallets.",
        query: funnel(
          [ev("onboarding_started"), ev("onboarding_account_created"), ev("onboarding_completed")],
          { breakdown: "named" },
        ),
      },
      {
        name: "Entry cohorts (campaign crossing)",
        description:
          "campaign hand-offs vs shared claim links vs direct arrivals. entry=campaign comes from the hand-off's constant src=campaign label — a cohort split, never per-user.",
        query: trends([ev("onboarding_started")], { breakdown: ["entry"] }),
      },
      {
        name: "Campaign-to-first-payment funnel",
        description:
          "Campaign entrants (entry=campaign) through completion to their first send. Per-device via the persistent device id; 30-day window since the first payment can lag onboarding.",
        query: funnel(
          [
            ev("onboarding_started", { filters: [where("entry", "campaign")] }),
            ev("onboarding_completed"),
            ev("send_submitted"),
          ],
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
        description: "The free-window cohort vs paying users, on completions.",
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
          "Named completions only. onboarding_tag_custody is the alternate middle step; a funnel step takes one event, so custody-path claims show as step-2 drop-off here.",
        query: funnel([
          ev("onboarding_account_created"),
          ev("onboarding_tag_claimed"),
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
    ],
  },
  {
    name: "Registration deposit (deposit-to-skip)",
    description:
      "The campaign's paid admission path, between onboarding_account_created and onboarding_tag_claimed (docs/analytics/dashboards.md §1b). No event carries an address or amount; the shown/funded/swept laps latch per registration.",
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
      "Paylink lifecycle: the ~24h-delayed degraded copy (paylink_funnel, distinct_id = HMAC'd link id — a separate id space, never joinable to a device) plus the realtime create-side events (docs/analytics/dashboards.md §5). Precision numbers live in the Postgres k=5 views.",
    insights: [
      {
        name: "Lifecycle funnel (degraded)",
        description:
          "Per-link funnel over the degraded copy; day-truncated timestamps, so the window is wide.",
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
        description: "created stage as a separate trend (creation precedes the open→claim funnel).",
        query: trends([ev("paylink_funnel", { filters: [where("stage", "created")] })]),
      },
      {
        name: "Time-to-claim buckets",
        description: "Server-computed buckets only; out_of_order marks negative deltas.",
        query: trends([ev("paylink_funnel", { filters: [where("stage", "claimed")] })], {
          breakdown: ["time_to_claim"],
        }),
      },
      {
        name: "Create per-step funnel",
        description: "Realtime /events side.",
        query: funnel([
          ev("paylink_create_opened"),
          ev("paylink_create_amount_confirmed"),
          ev("paylink_create_submitted"),
        ]),
      },
      {
        name: "Landing page views",
        description: "paylink-web's identifier-free landing beacon.",
        query: trends([ev("paylink_landing_view")], { breakdown: ["path"] }),
      },
      {
        name: "Claim failures",
        description: "action_failed for paylink:create / paylink:claim / paylink:reclaim.",
        query: trends(
          [
            ev("action_failed", {
              filters: [where("action", "paylink:create", "paylink:claim", "paylink:reclaim")],
            }),
          ],
          { breakdown: ["code"] },
        ),
      },
    ],
  },
  {
    name: "Activation",
    description:
      "Cross-flow activation spine (docs/analytics/dashboards.md §6): does a booted device reach funding and a first send, and how fast. Real per-device reads over the persistent anonymous device id; week-active devices anchor on pxe_boot_completed, which keeps the identifier-free campaign/paylink streams out of the denominator.",
    insights: [
      {
        name: "Session funnel",
        description:
          "Started → deposit → payment per device. 30-day window — funding and the first send can lag the boot by days.",
        query: funnel([ev("pxe_boot_completed"), ev("deposit_swept"), ev("send_submitted")], {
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
          "Per device, first onboarding_completed to first deposit_funded (web has no install, so onboarding is the start), with the swept lap alongside. Hours; devices funded before completing onboarding are excluded.",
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
  from events where event = 'onboarding_completed' group by distinct_id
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
      "Client pings from launch-campaign-web (identifier-free by construction — every ping forwards under one shared distinct_id, so panels read counts and rates, never per-user paths). Companion doc: docs/analytics/campaign-dashboards.md §6.",
    insights: [
      {
        name: "Waitlist funnel",
        description:
          "Day-level step counts, not a person funnel (pings share one id on purpose). Reserve conversion: pass ≥ 70%, review < 50% — the passkey ceremony is losing users.",
        query: hogql(`
select toStartOfDay(timestamp) as day,
  countIf(event = 'campaign_landing_view') as landing,
  countIf(event = 'campaign_name_checked') as name_checked,
  countIf(event = 'campaign_reserve_started') as reserve_started,
  countIf(event = 'campaign_reserved') as reserved,
  round(reserved / nullIf(reserve_started, 0), 3) as reserve_conversion
from events
where event in ('campaign_landing_view', 'campaign_name_checked', 'campaign_reserve_started', 'campaign_reserved')
  and timestamp > now() - interval 60 day
group by day order by day desc`),
      },
      {
        name: "Landing views by channel",
        description: "Acquisition mix at the top of the funnel; page splits landing vs invite.",
        query: trends([ev("campaign_landing_view")], { breakdown: ["source", "page"] }),
      },
      {
        name: "Reserve failures",
        description: "Which wall reserve hits (taken | blocked | passkey_cancelled | retry).",
        query: trends([ev("campaign_reserve_failed")], { breakdown: ["code"] }),
      },
      {
        name: "Name-check verdicts",
        description: "How often the first pick is already taken/blocked.",
        query: trends([ev("campaign_name_checked")], { breakdown: ["status"] }),
      },
      {
        name: "Free-window share",
        description: "Reserved under the waiver vs paying.",
        query: trends([ev("campaign_reserved")], { breakdown: ["fee_waived"] }),
      },
      {
        name: "Queue → granted → launch",
        description:
          "The post-reserve wait resolving into a wallet entry; join with the wallet's Entry cohorts panel (onboarding_started · entry=campaign) for the cross-app read. Granted→launch: pass ≥ 50% within 7 days, review < 30%.",
        query: hogql(`
select toStartOfDay(timestamp) as day,
  countIf(event = 'campaign_queue_viewed') as queue_viewed,
  countIf(event = 'campaign_granted_seen') as granted_seen,
  countIf(event = 'campaign_launch_app_clicked') as launch_clicked,
  round(launch_clicked / nullIf(granted_seen, 0), 3) as granted_to_launch
from events
where event in ('campaign_queue_viewed', 'campaign_granted_seen', 'campaign_launch_app_clicked')
  and timestamp > now() - interval 60 day
group by day order by day desc`),
      },
    ],
  },
  {
    name: "Campaign — queue mechanics",
    description:
      "Forwarded facts from campaign Postgres (day-truncated, constant distinct_id, closed props — counts, not people; per-user questions belong in Postgres). Companion doc: docs/analytics/campaign-dashboards.md §7.",
    insights: [
      {
        name: "Signups/day vs targets",
        description:
          "Target ~20,000 by campaign end; review if cumulative pace stays under the 7,804 floor for 3 consecutive days.",
        query: trends([ev("campaign_signup")], { breakdown: ["source"], dateFrom: "-60d" }),
      },
      {
        name: "Referred share",
        description: "Invite-attributed vs organic signups.",
        query: trends([ev("campaign_signup")], { breakdown: ["referred"], dateFrom: "-60d" }),
      },
      {
        name: "Referral conversion",
        description: "Visit → signup conversion of invite links, per day.",
        query: hogql(`
select toStartOfDay(timestamp) as day,
  countIf(event = 'campaign_invite_visited') as visited,
  countIf(event = 'campaign_invite_converted') as converted,
  round(converted / nullIf(visited, 0), 3) as visit_to_signup
from events
where event in ('campaign_invite_visited', 'campaign_invite_converted')
  and timestamp > now() - interval 60 day
group by day order by day desc`),
      },
      {
        name: "Referral credit",
        description:
          "Invited signups that went on to reserve a tag (the inviter's credit), per day. Reserve dates lag signup dates.",
        query: hogql(`
select toStartOfDay(timestamp) as day,
  countIf(event = 'campaign_invite_converted') as signed_up,
  countIf(event = 'campaign_invite_reserved') as reserved
from events
where event in ('campaign_invite_converted', 'campaign_invite_reserved')
  and timestamp > now() - interval 60 day
group by day order by day desc`),
      },
      {
        name: "K-factor",
        description:
          "Invited signups generated per signup, per week (exact attribution: Postgres).",
        query: hogql(`
select toStartOfWeek(timestamp) as week,
  countIf(event = 'campaign_invite_converted') as invited_signups,
  countIf(event = 'campaign_signup') as signups,
  round(invited_signups / nullIf(signups, 0), 3) as k_factor
from events
where event in ('campaign_invite_converted', 'campaign_signup')
  and timestamp > now() - interval 90 day
group by week order by week desc`),
      },
      {
        name: "Admits by lane",
        description:
          "Operator batches vs queue-front promotions vs paid entries. Rows granted before lane stamping (or by the wallet's deposit path, which writes nothing back yet) carry no lane.",
        query: trends([ev("campaign_access_granted")], { breakdown: ["lane"], dateFrom: "-60d" }),
      },
      {
        name: "Verification split",
        description:
          'past-zk-user vs aztec-sale, split by awarded; "both" needs the per-user Postgres query.',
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
          "CTR per broadcast day. Delivered counts are self-reported by service workers: a missing delivery means unknown, not failed.",
        query: hogql(`
select toStartOfDay(timestamp) as day,
  countIf(event = 'campaign_push_delivered') as delivered,
  countIf(event = 'campaign_push_clicked') as clicked,
  round(clicked / nullIf(delivered, 0), 3) as ctr
from events
where event in ('campaign_push_delivered', 'campaign_push_clicked')
  and timestamp > now() - interval 60 day
group by day order by day desc`),
      },
      {
        name: "Reserve → granted → launch",
        description:
          "Counts joined by date, not by person — no shared id exists, on purpose. reserved and launch_clicked are pings; access_granted is a day-truncated fact.",
        query: hogql(`
select toStartOfDay(timestamp) as day,
  countIf(event = 'campaign_reserved') as reserved,
  countIf(event = 'campaign_access_granted') as access_granted,
  countIf(event = 'campaign_launch_app_clicked') as launch_clicked
from events
where event in ('campaign_reserved', 'campaign_access_granted', 'campaign_launch_app_clicked')
  and timestamp > now() - interval 60 day
group by day order by day desc`),
      },
    ],
  },
]
