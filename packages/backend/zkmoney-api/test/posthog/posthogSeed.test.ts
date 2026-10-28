import { describe, expect, it } from "vitest"

import {
  PASSKEY_CEREMONY_ENUM_PROPS,
  PASSKEY_TELEMETRY_PLATFORMS,
} from "../../../../passkey-web/src/policy/passkeyTelemetryVocabulary.ts"
import {
  FORWARDED_EVENTS,
  FORWARDED_PROPS,
  ONBOARDING_EVENT_PROPS,
  WALLET_USAGE_EVENTS,
} from "../../src/routes/events.js"
import { PAYLINK_AMOUNT_BUCKETS, PaylinkEventSchema } from "../../src/routes/paylinkEvents.js"
import { isSubset, planReset, runSeed, type SeedTarget } from "../../src/posthog/seed.js"
import {
  CAMPAIGN_EVENT_PROPS,
  CAMPAIGN_VALUES,
  DASHBOARDS,
  INSIGHT_DESCRIPTION_MAX_LENGTH,
  KNOWN_EVENTS,
  KNOWN_PROPS,
  KNOWN_VALUES,
  LABEL_SEPARATORS,
  ONBOARDING_VALUES,
  SEED_TAG,
  trends,
  WALLET_VALUES,
} from "../../src/posthog/seedSpec.js"

// ---------- spec integrity ----------

type Json = Record<string, unknown>

function walk(node: unknown, visit: (obj: Json) => void): void {
  if (Array.isArray(node)) {
    for (const item of node) walk(item, visit)
  } else if (node && typeof node === "object") {
    visit(node as Json)
    for (const value of Object.values(node)) walk(value, visit)
  }
}

/** Single-quoted HogQL literals that are not a known event, a known prop value or a label separator. */
const unknownLiterals = (query: string): string[] =>
  [...query.matchAll(/'([^']+)'/g)]
    .map(([, token]) => token)
    .filter(
      (token) =>
        !KNOWN_EVENTS.has(token) &&
        !KNOWN_VALUES.has(token) &&
        !CAMPAIGN_VALUES.has(token) &&
        !WALLET_VALUES.has(token) &&
        !ONBOARDING_VALUES.has(token) &&
        !LABEL_SEPARATORS.has(token),
    )

const hogqlText = (query: Json): string => (query.source as Json).query as string

describe("seed spec", () => {
  it("has unique dashboard and insight names", () => {
    const dashboardNames = DASHBOARDS.map((d) => d.name)
    expect(new Set(dashboardNames).size).toBe(dashboardNames.length)
    const insightNames = DASHBOARDS.flatMap((d) => d.insights.map((i) => i.name))
    expect(new Set(insightNames).size).toBe(insightNames.length)
  })

  it("keeps former names apart from each other and from current names", () => {
    const groups: { name: string; formerNames?: string[] }[][] = [
      DASHBOARDS,
      DASHBOARDS.flatMap((d) => d.insights),
    ]
    for (const objects of groups) {
      const current = new Set(objects.map((o) => o.name))
      const former = objects.flatMap((o) => o.formerNames ?? [])
      expect(new Set(former).size).toBe(former.length)
      expect(former.filter((name) => current.has(name))).toEqual([])
    }
  })

  it("keeps every insight description within PostHog's limit", () => {
    for (const dashboard of DASHBOARDS) {
      for (const insight of dashboard.insights) {
        expect(
          insight.description?.length ?? 0,
          `${dashboard.name} / ${insight.name}`,
        ).toBeLessThanOrEqual(INSIGHT_DESCRIPTION_MAX_LENGTH)
      }
    }
  })

  it("references only known events", () => {
    for (const dashboard of DASHBOARDS) {
      for (const insight of dashboard.insights) {
        walk(insight.query, (obj) => {
          if (obj.kind === "EventsNode" && obj.event !== null) {
            expect(KNOWN_EVENTS.has(String(obj.event)), `${insight.name}: ${obj.event}`).toBe(true)
          }
          if (obj.kind === "HogQLQuery") {
            expect(unknownLiterals(String(obj.query)), insight.name).toEqual([])
          }
        })
      }
    }
  })

  it("rejects a HogQL literal that is not a known event, value or label separator", () => {
    const query = `select concat(properties.os, ' · ', properties.browser), concat(properties.os, ' / ')
from events
where event = 'passkey_ceremony' and properties.provider in ('bitwarden', 'lastpass')
  and properties.platform = 'campaign_web'`
    expect(unknownLiterals(query)).toEqual([" / ", "lastpass", "campaign_web"])
  })

  it("knows only passkey vocabulary values", () => {
    const vocabulary = new Set<string>([
      ...PASSKEY_TELEMETRY_PLATFORMS,
      ...Object.values(PASSKEY_CEREMONY_ENUM_PROPS).flat(),
    ])
    for (const value of KNOWN_VALUES) expect(vocabulary.has(value), value).toBe(true)
  })

  it("references only known event properties", () => {
    for (const dashboard of DASHBOARDS) {
      for (const insight of dashboard.insights) {
        walk(insight.query, (obj) => {
          const props: string[] = []
          if (typeof obj.breakdown === "string") props.push(obj.breakdown)
          if (typeof obj.property === "string") props.push(obj.property)
          if (typeof obj.math_property === "string") props.push(obj.math_property)
          if (obj.operator === "exact" && typeof obj.key === "string") props.push(obj.key)
          if (obj.kind === "HogQLQuery") {
            for (const [, prop] of String(obj.query).matchAll(
              /properties\.([a-zA-Z_][a-zA-Z_0-9]*)/g,
            )) {
              props.push(prop)
            }
          }
          for (const prop of props) {
            expect(KNOWN_PROPS.has(prop), `${insight.name}: ${prop}`).toBe(true)
          }
        })
      }
    }
  })

  // The seeder upserts by name, so a definition here would recreate retired report panels.
  it("defines no error-report panels", () => {
    const names = DASHBOARDS.flatMap((d) => [d.name, ...d.insights.map((i) => i.name)])
    for (const name of [
      "Error reports",
      "Latest error reports",
      "Error reports per day",
      "Common reported error categories",
      "Error reports by provider and browser",
    ]) {
      expect(names).not.toContain(name)
    }
    expect(JSON.stringify(DASHBOARDS)).not.toContain("error_reported")
    expect(JSON.stringify(DASHBOARDS).toLowerCase()).not.toContain("error report")
  })

  it("names every exported event on some panel, or says why it has none", () => {
    // An event exported for ad-hoc queries only goes here, with the reason no panel reads it.
    const unpanelled = new Map<string, string>([
      [
        "address_publish_deferred",
        "diagnostic on the deferred-broadcast path; read ad hoc, no panel of its own",
      ],
      ["onboarding_tag_custody", "no current build sends it; listed only to match the hourly index"],
      ["backup_passkey_add", "no screen sends it yet; a panel follows once backups have data"],
      ["backup_passkey_sign_in", "no screen sends it yet; a panel follows once backups have data"],
    ])
    const referenced = new Set<string>()
    for (const dashboard of DASHBOARDS) {
      for (const insight of dashboard.insights) {
        walk(insight.query, (obj) => {
          if (obj.kind === "EventsNode" && obj.event !== null) referenced.add(String(obj.event))
          if (obj.kind === "HogQLQuery") {
            for (const [, token] of String(obj.query).matchAll(/'([^']+)'/g)) referenced.add(token)
          }
        })
      }
    }
    const missing = [...FORWARDED_EVENTS].filter((e) => !referenced.has(e) && !unpanelled.has(e))
    expect(missing).toEqual([])
    for (const event of unpanelled.keys()) {
      expect(FORWARDED_EVENTS.has(event), event).toBe(true)
      expect(referenced.has(event), `${event} has a panel now; drop its exemption`).toBe(false)
    }
  })

  it("knows only events the export sends, plus the server-made streams", () => {
    const serverMade = new Set([
      "paylink_funnel",
      "campaign_signup",
      "campaign_tag_earned",
      "campaign_access_granted",
      "campaign_reward_awarded",
      "campaign_eligibility_claimed",
      "campaign_invite_visited",
      "campaign_invite_converted",
      "campaign_invite_reserved",
      "campaign_push_delivered",
      "campaign_push_clicked",
    ])
    for (const event of KNOWN_EVENTS) {
      expect(FORWARDED_EVENTS.has(event) || serverMade.has(event), event).toBe(true)
    }
  })

  it("filters and breaks down exported events only on values the export keeps", () => {
    // The onboarding events leave through their own projection, not FORWARDED_PROPS.
    const specOf = (event: string, key: string) =>
      (ONBOARDING_EVENT_PROPS.get(event) ?? FORWARDED_PROPS)[key]
    const kept = (event: string, key: string, value: unknown) => {
      const spec = specOf(event, key)
      if (!spec) return false
      if (spec.kind === "bool") return typeof value === "boolean"
      if (spec.kind === "enum") return typeof value === "string" && spec.values.has(value)
      return typeof value === "number"
    }
    for (const dashboard of DASHBOARDS) {
      for (const insight of dashboard.insights) {
        const events: string[] = []
        walk(insight.query, (obj) => {
          if (obj.kind !== "EventsNode" || obj.event === null) return
          events.push(String(obj.event))
          if (!FORWARDED_EVENTS.has(String(obj.event))) return
          for (const filter of (obj.properties ?? []) as { key: string; value: unknown[] }[]) {
            for (const value of filter.value) {
              expect(
                kept(String(obj.event), filter.key, value),
                `${insight.name}: ${filter.key}=${value}`,
              ).toBe(true)
            }
          }
          if (typeof obj.math_property === "string") {
            expect(specOf(String(obj.event), obj.math_property)?.kind, insight.name).toBe("int")
          }
        })
        if (events.length === 0 || !events.every((e) => FORWARDED_EVENTS.has(e))) continue
        walk(insight.query, (obj) => {
          const props: string[] = []
          if (typeof obj.breakdown === "string") props.push(obj.breakdown)
          if (Array.isArray(obj.breakdowns)) {
            for (const b of obj.breakdowns as { property: string }[]) props.push(b.property)
          }
          for (const prop of props) {
            const exported = events.some((event) => specOf(event, prop))
            expect(exported, `${insight.name}: ${prop}`).toBe(true)
          }
        })
      }
    }
  })

  it("filters and breaks down the paylink copy only on what it carries", () => {
    const values: Record<string, ReadonlySet<string>> = {
      stage: new Set(PaylinkEventSchema.shape.stage.options),
      flavor: new Set(PaylinkEventSchema.shape.flavor.options),
      amount_bucket: new Set(PAYLINK_AMOUNT_BUCKETS),
    }
    // paylinkForward.ts adds these two; neither is a filter any panel needs.
    const breakdowns = new Set([...Object.keys(values), "time_to_claim", "app_version"])
    let checked = 0
    for (const dashboard of DASHBOARDS) {
      for (const insight of dashboard.insights) {
        const events: string[] = []
        walk(insight.query, (obj) => {
          if (obj.kind !== "EventsNode" || obj.event !== "paylink_funnel") {
            if (obj.kind === "EventsNode") events.push(String(obj.event))
            return
          }
          events.push("paylink_funnel")
          for (const filter of (obj.properties ?? []) as { key: string; value: unknown[] }[]) {
            for (const value of filter.value) {
              checked++
              expect(
                values[filter.key]?.has(String(value)),
                `${insight.name}: ${filter.key}=${value}`,
              ).toBe(true)
            }
          }
        })
        if (!events.length || !events.every((e) => e === "paylink_funnel")) continue
        walk(insight.query, (obj) => {
          const props: string[] = []
          if (typeof obj.breakdown === "string") props.push(obj.breakdown)
          if (Array.isArray(obj.breakdowns)) {
            for (const b of obj.breakdowns as { property: string }[]) props.push(b.property)
          }
          for (const prop of props)
            expect(breakdowns.has(prop), `${insight.name}: ${prop}`).toBe(true)
        })
      }
    }
    expect(checked).toBeGreaterThan(0)
  })

  it("names every series", () => {
    for (const dashboard of DASHBOARDS) {
      for (const insight of dashboard.insights) {
        walk(insight.query, (obj) => {
          if (obj.kind === "EventsNode")
            expect(obj.custom_name, insight.name).toEqual(expect.any(String))
        })
      }
    }
  })

  it("applies dashboard filters to every HogQL panel, with no fixed window", () => {
    for (const dashboard of DASHBOARDS) {
      for (const insight of dashboard.insights) {
        walk(insight.query, (obj) => {
          if (obj.kind !== "HogQLQuery") return
          expect(String(obj.query), insight.name).toContain("{filters}")
          expect(String(obj.query), insight.name).not.toMatch(/now\(\) - interval/)
          expect(obj.filters, insight.name).toMatchObject({ dateRange: { date_to: null } })
        })
      }
    }
  })

  it("looks up first observed events over all history", () => {
    // Dashboard filters choose the reported rows. On a first-event lookup they would turn "first
    // observed" into "first in the selected range".
    const allHistory: Record<string, string[]> = {
      "First observed send share": ["send_submitted"],
      "First observed swept deposit share": ["deposit_swept"],
      "Time to first observed funding": ["deposit_funded", "deposit_swept", "pxe_boot_completed"],
    }
    const insights = DASHBOARDS.flatMap((d) => d.insights)
    for (const [name, events] of Object.entries(allHistory)) {
      const query = hogqlText(insights.find((i) => i.name === name)!.query)
      const lookups = [
        ...query.matchAll(
          /min\(timestamp\)\)? as \w+\s+from events\s+where event = '(\w+)'( and \{filters\})?\s+group by distinct_id/g,
        ),
      ]
      const unfiltered = lookups.filter(([, , filtered]) => !filtered).map(([, event]) => event)
      expect(unfiltered.sort(), name).toEqual(events)
      expect(query, name).toContain("{filters}")
    }
  })

  it("keeps the retention panel long enough to show day 30", () => {
    const filters: Json[] = []
    for (const dashboard of DASHBOARDS) {
      for (const insight of dashboard.insights) {
        walk(insight.query, (obj) => {
          if (obj.kind === "RetentionQuery") filters.push(obj.retentionFilter as Json)
        })
      }
    }
    expect(filters.length).toBeGreaterThan(0)
    for (const filter of filters) {
      expect(filter.period).toBe("Day")
      // Interval 0 is the cohort's own day.
      expect(filter.totalIntervals).toBeGreaterThanOrEqual(31)
    }
  })

  it("breaks down by viewport only over events that carry one", () => {
    const viewport = FORWARDED_PROPS.viewport
    if (viewport.kind !== "enum") throw new Error("viewport is not an enum")
    let checked = 0
    for (const dashboard of DASHBOARDS) {
      for (const insight of dashboard.insights) {
        if (!JSON.stringify(insight.query).includes('"property":"viewport"')) continue
        walk(insight.query, (obj) => {
          if (obj.kind !== "EventsNode" || obj.event !== null) return
          checked++
          expect(obj.properties, insight.name).toEqual([
            { key: "viewport", value: [...viewport.values], operator: "exact", type: "event" },
          ])
        })
      }
    }
    expect(checked).toBeGreaterThan(0)
  })

  it("starts every running total at the first event", () => {
    // A running total that starts inside the range leaves out everything before it.
    let checked = 0
    for (const dashboard of DASHBOARDS) {
      for (const insight of dashboard.insights) {
        walk(insight.query, (obj) => {
          const display = (obj.trendsFilter as Json | undefined)?.display
          if (obj.kind !== "TrendsQuery" || display !== "ActionsLineGraphCumulative") return
          checked++
          expect(obj.dateRange, insight.name).toMatchObject({ date_from: "all" })
        })
      }
    }
    expect(checked).toBeGreaterThan(0)
  })

  it("keeps a formula and a running total together in one trends filter", () => {
    const series = [{ kind: "EventsNode", event: "x" }]
    const filterOf = (opts: Parameters<typeof trends>[1]) =>
      (trends(series, opts).source as Json).trendsFilter
    expect(filterOf({ cumulative: true, formula: "A / B" })).toEqual({
      display: "ActionsLineGraphCumulative",
      formula: "A / B",
    })
    expect(filterOf({ formula: "A / B" })).toEqual({ formula: "A / B" })
    expect(filterOf({ cumulative: true })).toEqual({ display: "ActionsLineGraphCumulative" })
    expect(filterOf({})).toBeUndefined()
  })

  it("gives every funnel at least two steps", () => {
    for (const dashboard of DASHBOARDS) {
      for (const insight of dashboard.insights) {
        walk(insight.query, (obj) => {
          if (obj.kind === "FunnelsQuery") {
            expect((obj.series as unknown[]).length, insight.name).toBeGreaterThanOrEqual(2)
          }
        })
      }
    }
  })

  it("draws at most seven series per chart", () => {
    // A breakdown chart draws the top values its query keeps plus the values it never folds away.
    const breakdownSeries: Record<string, { top: number; extra: string[] }> = {
      "Campaign creation share by provider, weekly": {
        top: 4,
        extra: ["other", "not_reported", "unknown"],
      },
      "Wallet signup creation share by provider, weekly": {
        top: 4,
        extra: ["other", "not_reported", "unknown"],
      },
      "Success rate by OS and browser, weekly": { top: 7, extra: [] },
    }
    for (const dashboard of DASHBOARDS) {
      for (const insight of dashboard.insights) {
        const settings = insight.query.chartSettings as Json | undefined
        if (!settings) continue
        const yAxis = settings.yAxis as unknown[]
        let series = yAxis.length
        if (settings.seriesBreakdownColumn) {
          const bound = breakdownSeries[insight.name]
          expect(bound, `${insight.name}: breakdown chart with no series bound`).toBeDefined()
          const query = hogqlText(insight.query)
          expect(query, insight.name).toMatch(new RegExp(`\\blimit ${bound.top}\\b`))
          for (const value of bound.extra) expect(query, insight.name).toContain(`'${value}'`)
          expect(yAxis, insight.name).toHaveLength(1)
          series = bound.top + bound.extra.length
        }
        expect(series, insight.name).toBeLessThanOrEqual(7)
      }
    }
  })
})

// ---------- upsert engine ----------

interface Call {
  method: string
  url: string
  body?: Json
}

interface ServerState {
  dashboards: Json[]
  insights: Json[]
}

function fakeServer(initial: Partial<ServerState> = {}) {
  const state: ServerState = {
    dashboards: [...(initial.dashboards ?? [])],
    insights: [...(initial.insights ?? [])],
  }
  const calls: Call[] = []
  let nextId = 1000
  const respond = (payload: unknown) => ({
    ok: true,
    status: 200,
    json: async () => payload,
    text: async () => "",
  })
  const fetchFn = (async (url: string, init: { method?: string; body?: string }) => {
    const method = init.method ?? "GET"
    const body = init.body ? (JSON.parse(init.body) as Json) : undefined
    calls.push({ method, url, body })
    const resource = url.includes("/dashboards/") ? "dashboards" : "insights"
    if (method === "GET") return respond({ results: state[resource], next: null })
    if (method === "POST") {
      const created = { id: nextId++, ...body }
      state[resource].push(created)
      return respond(created)
    }
    const id = Number(url.match(/\/(\d+)\/$/)?.[1])
    const row = state[resource].find((r) => r.id === id)
    if (row) Object.assign(row, body)
    return respond(row ?? {})
  }) as unknown as typeof fetch
  return { state, calls, fetchFn }
}

const target = (fetchFn: typeof fetch): SeedTarget => ({
  host: "https://posthog.test",
  projectId: "42",
  apiKey: "phx_test",
  fetchFn,
})

const SPEC = [
  {
    name: "Dash A",
    description: "dash a",
    insights: [
      { name: "Insight 1", description: "one", query: { kind: "X", a: 1 } },
      { name: "Insight 2", description: "two", query: { kind: "Y", b: [1, 2] } },
    ],
  },
]

describe("runSeed", () => {
  it("creates everything on an empty project", async () => {
    const server = fakeServer()
    const summary = await runSeed(target(server.fetchFn), { dashboards: SPEC })
    expect(summary.actions.map((a) => a.kind)).toEqual(["create", "create", "create"])
    expect(server.state.dashboards).toHaveLength(1)
    expect(server.state.insights).toHaveLength(2)
    expect(server.state.insights[0].tags).toEqual([SEED_TAG])
    expect(server.state.insights[0].dashboards).toEqual([server.state.dashboards[0].id])
  })

  it("is idempotent: a second run against its own output changes nothing", async () => {
    const server = fakeServer()
    await runSeed(target(server.fetchFn), { dashboards: SPEC })
    const before = server.calls.length
    const summary = await runSeed(target(server.fetchFn), { dashboards: SPEC })
    expect(summary.actions.every((a) => a.kind === "unchanged")).toBe(true)
    // Only the two GET listings — no writes.
    expect(server.calls.slice(before).map((c) => c.method)).toEqual(["GET", "GET"])
  })

  it("tolerates server-added defaults but patches real drift", async () => {
    const server = fakeServer()
    await runSeed(target(server.fetchFn), { dashboards: SPEC })
    const stored = server.state.insights.find((i) => i.name === "Insight 1")!
    stored.query = { kind: "X", a: 1, server_default: true }
    const tolerant = await runSeed(target(server.fetchFn), { dashboards: SPEC })
    expect(tolerant.actions.filter((a) => a.name === "Insight 1")[0].kind).toBe("unchanged")

    stored.query = { kind: "X", a: 2 }
    const drifted = await runSeed(target(server.fetchFn), { dashboards: SPEC })
    expect(drifted.actions.filter((a) => a.name === "Insight 1")[0].kind).toBe("update")
    expect(stored.query).toEqual({ kind: "X", a: 1 })
  })

  it("adopts a same-name insight: stamps the tag, keeps extra placements", async () => {
    const server = fakeServer({
      dashboards: [{ id: 1, name: "Dash A", description: "dash a", tags: [SEED_TAG] }],
      insights: [
        {
          id: 2,
          name: "Insight 1",
          description: "one",
          query: { kind: "X", a: 1 },
          tags: ["analyst"],
          dashboards: [7],
        },
      ],
    })
    const summary = await runSeed(target(server.fetchFn), { dashboards: SPEC })
    expect(summary.actions.filter((a) => a.name === "Insight 1")[0].kind).toBe("update")
    const stored = server.state.insights.find((i) => i.id === 2)!
    expect(stored.tags).toEqual(["analyst", SEED_TAG])
    expect(stored.dashboards).toEqual([7, 1])
  })

  it("reports seeded orphans and prunes only when asked", async () => {
    const orphanRow = () => ({
      id: 9,
      name: "Gone",
      query: {},
      tags: [SEED_TAG],
      dashboards: [],
    })
    const reported = fakeServer({ insights: [orphanRow()] })
    const summary = await runSeed(target(reported.fetchFn), { dashboards: SPEC })
    expect(summary.actions.find((a) => a.name === "Gone")?.kind).toBe("orphan")
    expect(reported.state.insights.find((i) => i.id === 9)?.deleted).toBeUndefined()

    const pruned = fakeServer({ insights: [orphanRow()] })
    await runSeed(target(pruned.fetchFn), { dashboards: SPEC, prune: true })
    expect(pruned.state.insights.find((i) => i.id === 9)?.deleted).toBe(true)
  })

  it("ignores untagged insights that are not in the spec", async () => {
    const server = fakeServer({
      insights: [{ id: 9, name: "Analyst insight", query: {}, tags: [], dashboards: [] }],
    })
    const summary = await runSeed(target(server.fetchFn), { dashboards: SPEC })
    expect(summary.actions.find((a) => a.name === "Analyst insight")).toBeUndefined()
  })

  it("writes nothing under --dry", async () => {
    const server = fakeServer()
    const summary = await runSeed(target(server.fetchFn), { dashboards: SPEC, dry: true })
    expect(summary.actions.map((a) => a.kind)).toEqual(["create", "create", "create"])
    expect(server.calls.every((c) => c.method === "GET")).toBe(true)
  })

  it("resets: deletes every dashboard and owned insight, then seeds from scratch", async () => {
    const server = fakeServer({
      dashboards: [
        { id: 1, name: "Dash A", description: "dash a", tags: [SEED_TAG] },
        { id: 2, name: "Analyst dash", tags: [] },
      ],
      insights: [
        { id: 3, name: "Insight 1", query: { kind: "X", a: 1 }, tags: [], dashboards: [1] },
        { id: 4, name: "Gone", query: {}, tags: [SEED_TAG], dashboards: [1] },
        { id: 5, name: "Analyst insight", query: {}, tags: [], dashboards: [2] },
      ],
    })
    const reset = await planReset(target(server.fetchFn), SPEC)
    const summary = await runSeed(target(server.fetchFn), { dashboards: SPEC, reset })
    expect(summary.actions.filter((a) => a.kind === "delete").map((a) => a.name)).toEqual([
      "Dash A",
      "Analyst dash",
      "Insight 1",
      "Gone",
    ])
    const live = (rows: Json[]) => rows.filter((r) => !r.deleted).map((r) => r.name)
    expect(live(server.state.dashboards)).toEqual(["Dash A"])
    expect(live(server.state.insights)).toEqual(["Analyst insight", "Insight 1", "Insight 2"])
    const dash = server.state.dashboards.find((d) => !d.deleted)!
    expect(dash.id).not.toBe(1)
    expect(
      server.state.insights.find((i) => i.name === "Insight 1" && !i.deleted)?.dashboards,
    ).toEqual([dash.id])
  })

  it("plans a reset under --dry without writing", async () => {
    const server = fakeServer({
      dashboards: [{ id: 1, name: "Dash A", description: "dash a", tags: [SEED_TAG] }],
    })
    const reset = await planReset(target(server.fetchFn), SPEC)
    const summary = await runSeed(target(server.fetchFn), { dashboards: SPEC, reset, dry: true })
    expect(summary.actions.map((a) => a.kind)).toEqual(["delete", "create", "create", "create"])
    expect(server.calls.every((c) => c.method === "GET")).toBe(true)
  })

  it("resets only the planned objects", async () => {
    const server = fakeServer({ dashboards: [{ id: 1, name: "Old", tags: [] }] })
    const reset = await planReset(target(server.fetchFn), SPEC)
    server.state.dashboards.push({ id: 2, name: "Made during the prompt", tags: [] })
    await runSeed(target(server.fetchFn), { dashboards: SPEC, reset })
    expect(server.state.dashboards.find((d) => d.id === 1)?.deleted).toBe(true)
    expect(server.state.dashboards.find((d) => d.id === 2)?.deleted).toBeUndefined()
  })

  it("matches a spec-named object added after planning instead of duplicating it", async () => {
    const server = fakeServer({ dashboards: [{ id: 1, name: "Dash A", tags: [SEED_TAG] }] })
    const reset = await planReset(target(server.fetchFn), SPEC)
    server.state.dashboards.push({ id: 2, name: "Dash A", description: "dash a", tags: [SEED_TAG] })
    const summary = await runSeed(target(server.fetchFn), { dashboards: SPEC, reset })
    expect(summary.actions.find((a) => a.type === "dashboard" && a.kind !== "delete")?.kind).toBe(
      "unchanged",
    )
    expect(server.state.dashboards.filter((d) => d.name === "Dash A" && !d.deleted)).toHaveLength(1)
  })

  it("filters dashboards and insights by their own planned IDs", async () => {
    const server = fakeServer({
      insights: [{ id: 7, name: "Analyst insight", tags: [SEED_TAG] }],
    })
    const reset = await planReset(target(server.fetchFn), SPEC)
    server.state.dashboards.push({ id: 7, name: "Dash A", description: "dash a", tags: [SEED_TAG] })
    await runSeed(target(server.fetchFn), { dashboards: SPEC, reset })
    expect(server.state.dashboards.filter((d) => d.name === "Dash A" && !d.deleted)).toHaveLength(1)
  })

  it.each(["/dashboards/", "/insights/"])(
    "writes nothing when a reset's %s read fails after planning",
    async (failing) => {
      const server = fakeServer({
        dashboards: [{ id: 1, name: "Old", tags: [] }],
        insights: [{ id: 2, name: "Old insight", tags: [SEED_TAG] }],
      })
      const reset = await planReset(target(server.fetchFn), SPEC)
      const fetchFn = (async (url: string, init: { method?: string }) =>
        (init.method ?? "GET") === "GET" && url.includes(failing)
          ? { ok: false, status: 500, json: async () => ({}), text: async () => "boom" }
          : (server.fetchFn as unknown as (u: string, i: unknown) => Promise<unknown>)(
              url,
              init,
            )) as unknown as typeof fetch
      await expect(runSeed(target(fetchFn), { dashboards: SPEC, reset })).rejects.toThrow(/500/)
      expect(server.calls.every((c) => c.method === "GET")).toBe(true)
    },
  )

  it("does not prune outside the confirmed reset plan", async () => {
    const server = fakeServer()
    const reset = await planReset(target(server.fetchFn), SPEC)
    server.state.insights.push({ id: 9, name: "Added during the prompt", tags: [SEED_TAG] })
    const summary = await runSeed(target(server.fetchFn), { dashboards: SPEC, reset, prune: true })
    expect(server.state.insights.find((i) => i.id === 9)?.deleted).toBeUndefined()
    expect(summary.actions).toContainEqual({
      kind: "orphan",
      type: "insight",
      name: "Added during the prompt",
    })
  })

  it("drops deleted dashboards from an insight added during the prompt", async () => {
    const server = fakeServer({ dashboards: [{ id: 1, name: "Old", tags: [] }] })
    const reset = await planReset(target(server.fetchFn), SPEC)
    server.state.dashboards.push({ id: 77, name: "Analyst board", tags: [] })
    server.state.insights.push({
      id: 9,
      name: "Insight 1",
      description: "one",
      query: { kind: "X", a: 1 },
      tags: [SEED_TAG],
      dashboards: [1, 77],
    })
    await runSeed(target(server.fetchFn), { dashboards: SPEC, reset })
    const patch = server.calls.find((c) => c.method === "PATCH" && c.url.endsWith("/insights/9/"))
    const dashA = server.state.dashboards.find((d) => d.name === "Dash A")?.id
    expect(patch?.body?.dashboards).toEqual([77, dashA])
  })

  it("reports each reset delete as it lands", async () => {
    const server = fakeServer({ dashboards: [{ id: 1, name: "Old", tags: [] }] })
    const reset = await planReset(target(server.fetchFn), SPEC)
    const deleted: string[] = []
    await runSeed(target(server.fetchFn), {
      dashboards: SPEC,
      reset,
      onDeleted: (type, name) => deleted.push(`${type} ${name}`),
    })
    expect(deleted).toEqual(["dashboard Old"])
  })

  it("plans a reset without writing when a list read fails", async () => {
    const server = fakeServer({ dashboards: [{ id: 1, name: "Old", tags: [] }] })
    const fetchFn = (async (url: string, init: { method?: string }) =>
      url.includes("/insights/")
        ? { ok: false, status: 500, json: async () => ({}), text: async () => "boom" }
        : (server.fetchFn as unknown as (u: string, i: unknown) => Promise<unknown>)(
            url,
            init,
          )) as unknown as typeof fetch
    await expect(planReset(target(fetchFn), SPEC)).rejects.toThrow(/500/)
    expect(server.calls.every((c) => c.method === "GET")).toBe(true)
  })

  it("follows list pagination", async () => {
    const base = fakeServer({
      dashboards: [{ id: 1, name: "Dash A", description: "dash a", tags: [SEED_TAG] }],
    })
    let dashboardPage = 0
    const fetchFn = (async (url: string, init: { method?: string }) => {
      if ((init.method ?? "GET") === "GET" && url.includes("/dashboards/")) {
        dashboardPage++
        if (dashboardPage === 1) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ results: [], next: `${url}&page=2` }),
            text: async () => "",
          }
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ results: base.state.dashboards, next: null }),
          text: async () => "",
        }
      }
      return (base.fetchFn as unknown as (u: string, i: unknown) => Promise<unknown>)(url, init)
    }) as unknown as typeof fetch
    const summary = await runSeed(target(fetchFn), { dashboards: SPEC })
    expect(summary.actions.find((a) => a.type === "dashboard")?.kind).toBe("unchanged")
  })
})

const RENAMED_SPEC = [
  {
    name: "Dash A",
    formerNames: ["Old dash"],
    description: "dash a",
    insights: [
      {
        name: "Insight 1",
        formerNames: ["Oldest 1", "Old 1"],
        description: "one",
        query: { kind: "X", a: 1 },
      },
      { name: "Insight 2", description: "two", query: { kind: "Y", b: [1, 2] } },
    ],
  },
]

const legacyProject = (): ServerState => ({
  dashboards: [{ id: 1, name: "Old dash", description: "old", tags: [SEED_TAG] }],
  insights: [
    {
      id: 2,
      name: "Oldest 1",
      description: "old",
      query: { kind: "X", a: 0 },
      tags: [SEED_TAG, "analyst"],
      dashboards: [1, 7],
    },
    {
      id: 3,
      name: "Insight 2",
      description: "two",
      query: { kind: "Y", b: [1, 2] },
      tags: [SEED_TAG],
      dashboards: [1],
    },
  ],
})

describe("runSeed former names", () => {
  it("renames seeded objects in place, keeping IDs, tags and placements", async () => {
    const server = fakeServer(legacyProject())
    const summary = await runSeed(target(server.fetchFn), { dashboards: RENAMED_SPEC })
    expect(summary.actions).toEqual([
      { kind: "rename", type: "dashboard", name: "Dash A", from: "Old dash" },
      { kind: "rename", type: "insight", name: "Insight 1", from: "Oldest 1" },
      { kind: "unchanged", type: "insight", name: "Insight 2" },
    ])
    expect(server.calls.some((c) => c.method === "POST")).toBe(false)
    expect(server.state.dashboards).toEqual([
      { id: 1, name: "Dash A", description: "dash a", tags: [SEED_TAG] },
    ])
    expect(server.state.insights.find((i) => i.id === 2)).toEqual({
      id: 2,
      name: "Insight 1",
      description: "one",
      query: { kind: "X", a: 1 },
      tags: [SEED_TAG, "analyst"],
      dashboards: [1, 7],
    })
  })

  it("changes nothing on a second run", async () => {
    const server = fakeServer(legacyProject())
    await runSeed(target(server.fetchFn), { dashboards: RENAMED_SPEC })
    const before = server.calls.length
    const again = await runSeed(target(server.fetchFn), { dashboards: RENAMED_SPEC })
    expect(again.actions.every((a) => a.kind === "unchanged")).toBe(true)
    expect(server.calls.slice(before).map((c) => c.method)).toEqual(["GET", "GET"])
  })

  it("reports the same renames under --dry without writing", async () => {
    const dry = fakeServer(legacyProject())
    const planned = await runSeed(target(dry.fetchFn), { dashboards: RENAMED_SPEC, dry: true })
    expect(dry.calls.every((c) => c.method === "GET")).toBe(true)
    expect(dry.state).toEqual(legacyProject())
    const real = fakeServer(legacyProject())
    const applied = await runSeed(target(real.fetchFn), { dashboards: RENAMED_SPEC })
    expect(planned.actions).toEqual(applied.actions)
  })

  it("leaves a leftover under a former name alone, even with --prune", async () => {
    const leftover = { id: 4, name: "Old 1", query: {}, tags: [SEED_TAG], dashboards: [2] }
    const server = fakeServer({
      dashboards: [
        { id: 1, name: "Dash A", description: "dash a", tags: [SEED_TAG] },
        { id: 2, name: "Old dash", tags: [SEED_TAG] },
      ],
      insights: [
        {
          id: 3,
          name: "Insight 1",
          description: "one",
          query: { kind: "X", a: 1 },
          tags: [SEED_TAG],
          dashboards: [1],
        },
        { ...leftover },
      ],
    })
    const summary = await runSeed(target(server.fetchFn), { dashboards: RENAMED_SPEC, prune: true })
    expect(summary.actions.filter((a) => a.kind === "conflict")).toEqual([
      { kind: "conflict", type: "dashboard", name: "Dash A", from: "Old dash" },
      { kind: "conflict", type: "insight", name: "Insight 1", from: "Old 1" },
    ])
    expect(summary.actions.some((a) => a.kind === "prune" || a.kind === "rename")).toBe(false)
    expect(server.state.insights.find((i) => i.id === 4)).toEqual(leftover)
    expect(server.state.dashboards.find((d) => d.id === 2)).toEqual({
      id: 2,
      name: "Old dash",
      tags: [SEED_TAG],
    })
  })

  it("never takes over an untagged object under a former name", async () => {
    const analyst = { id: 5, name: "Old 1", description: "mine", query: {}, tags: [] }
    const server = fakeServer({ insights: [{ ...analyst }] })
    const summary = await runSeed(target(server.fetchFn), { dashboards: RENAMED_SPEC })
    expect(summary.actions.find((a) => a.name === "Insight 1")?.kind).toBe("create")
    expect(summary.actions.some((a) => a.kind === "conflict" || a.kind === "orphan")).toBe(false)
    expect(server.state.insights.find((i) => i.id === 5)).toEqual(analyst)
  })

  it.each([false, true])(
    "stops before any write when several objects carry former names of one (dry: %s)",
    async (dry) => {
      const server = fakeServer({
        insights: [
          { id: 5, name: "Oldest 1", query: {}, tags: [SEED_TAG] },
          { id: 6, name: "Old 1", query: {}, tags: [SEED_TAG] },
        ],
      })
      await expect(
        runSeed(target(server.fetchFn), { dashboards: RENAMED_SPEC, dry }),
      ).rejects.toThrow(/#5 "Oldest 1", #6 "Old 1"/)
      expect(server.calls.every((c) => c.method === "GET")).toBe(true)
    },
  )
})

describe("isSubset", () => {
  it("passes on extra stored keys, fails on drift", () => {
    expect(isSubset({ a: 1 }, { a: 1, b: 2 })).toBe(true)
    expect(isSubset({ a: 1 }, { a: 2 })).toBe(false)
    expect(isSubset({ a: [1, 2] }, { a: [1, 2] })).toBe(true)
    expect(isSubset({ a: [1, 2] }, { a: [1, 2, 3] })).toBe(false)
    expect(isSubset({ a: { b: 1 } }, { a: { b: 1, c: 3 } })).toBe(true)
    expect(isSubset({ a: 1 }, undefined)).toBe(false)
  })
})

describe("passkeys dashboard", () => {
  const dashboard = DASHBOARDS.find((d) => d.name === "Passkeys")!
  const queryOf = (name: string) =>
    hogqlText(dashboard.insights.find((insight) => insight.name === name)!.query)

  it("seeds one dashboard with every panel", async () => {
    const server = fakeServer()
    const summary = await runSeed(target(server.fetchFn), { dashboards: [dashboard], dry: true })
    expect(summary.actions.filter((a) => a.kind === "create")).toHaveLength(
      dashboard.insights.length + 1,
    )
    expect(summary.actions.find((a) => a.type === "dashboard")?.name).toBe("Passkeys")
  })

  it("hides a rate panel's groups under 5 events after aggregating them", () => {
    const countPanels = new Set([
      "Passkey attempts",
      "Credentials created",
      "Refusals by reason and provider",
    ])
    for (const insight of dashboard.insights) {
      if (countPanels.has(insight.name)) continue
      const query = queryOf(insight.name)
      const floor = query.match(/\b(having|where)\s+(\w+)\s*>=\s*5\b/)
      expect(floor, insight.name).not.toBeNull()
      const [, clause, column] = floor!
      const before = query.slice(0, floor!.index)
      expect(before, insight.name).toMatch(new RegExp(`\\b(count|sum)\\([^\\n]*\\bas ${column}\\b`))
      // A having clause follows its group by; a where clause filters the aggregating subquery.
      if (clause === "having") expect(before, insight.name).toMatch(/\bgroup by\b/)
      else expect(before.trimEnd().endsWith(")"), insight.name).toBe(true)
    }
  })

  const WEEKLY_CREATION_PANELS = [
    "Campaign creation share by provider, weekly",
    "Wallet signup creation share by provider, weekly",
  ]

  it("builds creation share from created credentials, whatever the outcome", () => {
    for (const name of [...WEEKLY_CREATION_PANELS, "Creation share by provider, complete"]) {
      const query = queryOf(name)
      expect(query).toContain("properties.credential_created = 'yes'")
      expect(query).not.toContain("properties.outcome")
    }
  })

  it("keeps not_reported and unknown as their own creation-share series", () => {
    for (const name of WEEKLY_CREATION_PANELS) {
      const query = queryOf(name)
      expect(query, name).toContain(
        "multiIf(c.provider in ('not_reported', 'unknown'), c.provider,",
      )
      expect(query, name).toContain(
        "properties.provider not in ('not_reported', 'other', 'unknown')",
      )
    }
  })

  it("names a front in both halves of its weekly creation chart", () => {
    // The front is a filter, not a breakdown, so neither chart's series count grows with the other
    // front's providers — and each front's top four are ranked within its own volume.
    for (const [name, front] of [
      ["Campaign creation share by provider, weekly", "campaign-web"],
      ["Wallet signup creation share by provider, weekly", "web-signup"],
    ] as const) {
      const fronts = [...queryOf(name).matchAll(/properties\.platform = '([\w-]+)'/g)].map(
        ([, value]) => value,
      )
      expect(fronts, name).toEqual([front, front])
    }
  })

  it("gives the complete creation table a denominator per week and front", () => {
    const query = queryOf("Creation share by provider, complete")
    expect(query).not.toContain("properties.platform =")
    expect(query).toContain("properties.platform as front")
    expect(query).toContain(
      "sum(creations) over (partition by week, front) as week_front_creations",
    )
    expect(query).toContain("group by week, front, provider")
    expect(query).toContain("where week_front_creations >= 5")
  })

  it("splits laptop sign-ups by the phone check and the route, and first-request closes from follow-up closes", () => {
    const query = queryOf("Laptop sign-ups by phone check")
    expect(query).toContain("properties.ceremony = 'create'")
    expect(query).toContain("properties.route as route")
    expect(query).toContain("group by os, phone_reach, route")
    const first = "properties.credential_created = 'no' and properties.prompts = '1'"
    expect(query.split(first)).toHaveLength(3)
    expect(query).toContain(
      "countIf(properties.credential_created = 'yes' and properties.reason = 'prompt_closed') as follow_up_closed",
    )
  })
})

// ---------- campaign dashboards ----------

const CAMPAIGN_DASHBOARDS = DASHBOARDS.filter((d) => d.name.startsWith("Campaign — "))

/**
 * The text of each `from events` scope of a HogQL query that does not apply `{filters}`: the scope
 * runs to its own query's end, an unmatched closing parenthesis or a group/order/limit clause.
 */
function scopesWithoutFilters(query: string): string[] {
  const missing: string[] = []
  for (const match of query.matchAll(/\bfrom events\b/g)) {
    let depth = 0
    let end = query.length
    for (let i = match.index! + match[0].length; i < query.length; i++) {
      if (query[i] === "(") depth++
      else if (query[i] === ")" && --depth < 0) {
        end = i
        break
      } else if (depth === 0 && /^(group by|order by|limit)\b/.test(query.slice(i))) {
        end = i
        break
      }
    }
    const scope = query.slice(match.index!, end)
    if (!scope.includes("{filters}")) missing.push(scope.trim())
  }
  return missing
}

/** The events a HogQL query counts per column alias, and its `round(a / nullIf(b, 0))` ratios. */
function ratiosOf(query: string): { num: string; den: string }[] {
  const columns = new Map<string, string>()
  for (const [, event, alias] of query.matchAll(/countIf\(event = '([a-z_]+)'[^)]*\) as (\w+)/g)) {
    columns.set(alias, event)
  }
  return [...query.matchAll(/round\((\w+) \/ nullIf\((\w+), 0\)/g)].map(([, num, den]) => {
    expect(columns.has(num) && columns.has(den), `${num} / ${den}`).toBe(true)
    return { num: columns.get(num)!, den: columns.get(den)! }
  })
}

const isPing = (event: string) => CAMPAIGN_EVENT_PROPS[event]?.includes("platform") ?? false

/**
 * Why a ratio would mislead under a property filter, if it would: the numerator must carry every
 * property the denominator carries, and both must come from the same stream.
 */
function ratioProblem(num: string, den: string): string | null {
  const numProps = CAMPAIGN_EVENT_PROPS[num]
  const denProps = CAMPAIGN_EVENT_PROPS[den]
  if (!numProps || !denProps) return `${num} / ${den}: unknown campaign event`
  if (isPing(num) !== isPing(den)) return `${num} / ${den}: mixes pings and facts`
  const lacking = denProps.filter((prop) => !numProps.includes(prop))
  return lacking.length ? `${num} / ${den}: numerator lacks ${lacking.join(", ")}` : null
}

const RENAMED_AT_2012: Record<string, string> = {
  "Signups/day vs targets": "Daily campaign signups by source",
  "Referred share": "Signups by referral status",
  "Referral conversion": "Invite visits and signups by day",
  "K-factor": "Referred signup ratio, weekly",
  "Push funnel": "Push deliveries and clicks by day",
}

/** Campaign insights published by earlier seeds, keyed by the commit whose spec seeded them. */
const LEGACY_CAMPAIGN_SEEDS = [
  {
    commit: "bc14ef8b6",
    names: {
      "Campaign — waitlist funnel": [
        "Waitlist funnel",
        "Landing views by channel",
        "Reserve failures",
        "Name-check verdicts",
        "Free-window share",
        "Queue → granted → launch",
        "Earned entries seen",
      ],
      "Campaign — queue mechanics": [
        "Signups/day vs targets",
        "Referred share",
        "Referral conversion",
        "Referral credit",
        "K-factor",
        "Admits by lane",
        "Verification split",
        "Reward mix",
        "Push funnel",
        "Reserve → granted → launch",
      ],
    },
    renamed: {
      "Free-window share": "Fee quote at reservation",
      ...RENAMED_AT_2012,
      "Admits by lane": "Operator grants by lane",
    },
    replaced: ["Queue → granted → launch", "Earned entries seen", "Reserve → granted → launch"],
    created: [
      "Tag screens seen",
      "Claim hand-offs by screen",
      "Claim hand-offs by route",
      "Sign-ins and automatic departures",
      "Hand-off health",
      "Plain hand-off reasons",
      "Hand-off receipt rejections",
      "Tag switches by screen",
      "Reminder email clicks",
      "In-app browser card shown",
      "In-app browser card taps",
      "In-app browser escapes",
      "Laptop help cards shown",
      "Laptop help card taps",
      "Why laptop sheets close",
      "Phone link arrivals",
      "Campaign signups, running total",
      "Tags earned by route",
      "Entry routes per day",
    ],
  },
  {
    commit: "a212cef13",
    names: {
      "Campaign — waitlist funnel": [
        "Waitlist funnel",
        "Landing views by channel",
        "Reserve failures",
        "Name-check verdicts",
        "Fee quote at reservation",
        "Tag screens seen",
        "Claim hand-offs by screen",
        "Claim hand-offs by route",
        "Sign-ins and automatic departures",
        "Hand-off health",
        "Plain hand-off reasons",
        "Hand-off receipt rejections",
        "Tag switches by screen",
      ],
      "Campaign — queue mechanics": [
        "Signups/day vs targets",
        "Referred share",
        "Referral conversion",
        "Referral credit",
        "K-factor",
        "Tags earned by route",
        "Operator grants by lane",
        "Verification split",
        "Reward mix",
        "Push funnel",
        "Entry routes per day",
      ],
    },
    renamed: RENAMED_AT_2012,
    replaced: [],
    created: [
      "Reminder email clicks",
      "In-app browser card shown",
      "In-app browser card taps",
      "In-app browser escapes",
      "Laptop help cards shown",
      "Laptop help card taps",
      "Why laptop sheets close",
      "Phone link arrivals",
      "Campaign signups, running total",
    ],
  },
]

describe("wallet geography dashboard", () => {
  const geography = DASHBOARDS.find((d) => d.name === "Wallet geography")!
  const readsGeography = (insight: { query: Json }) =>
    JSON.stringify(insight.query).includes("geo_")

  it("holds every panel that reads geography, so other panels are unchanged", () => {
    expect(geography.insights.length).toBeGreaterThan(0)
    for (const dashboard of DASHBOARDS) {
      for (const insight of dashboard.insights) {
        expect(readsGeography(insight), `${dashboard.name} / ${insight.name}`).toBe(
          dashboard === geography,
        )
      }
    }
  })

  it("reads only consented wallet events", () => {
    for (const insight of geography.insights) {
      const query = hogqlText(insight.query)
      const events = [...query.matchAll(/'([^']+)'/g)]
        .map(([, token]) => token)
        .filter((token) => KNOWN_EVENTS.has(token))
      if (events.length === 0) {
        expect(query, insight.name).toContain("properties.platform = 'web'")
      }
      for (const event of events) expect(WALLET_USAGE_EVENTS.has(event), event).toBe(true)
    }
  })

  it("shows events without a country as unknown instead of dropping them", () => {
    for (const insight of geography.insights) {
      const query = hogqlText(insight.query)
      if (!/as country\b/.test(query) || query.includes("geo_region is not null")) continue
      expect(query, insight.name).toContain("ifNull(properties.geo_country, 'unknown') as country")
    }
  })

  it("hides groups under 5 devices on every table", () => {
    for (const insight of geography.insights) {
      const query = hogqlText(insight.query)
      if (!query.includes("group by country")) continue
      expect(query, insight.name).toMatch(/having .*>= 5/)
    }
  })

  it("blanks each count under 5 devices on a table with several counts", () => {
    let multiCount = 0
    for (const insight of geography.insights) {
      const query = hogqlText(insight.query)
      const counts = [...query.matchAll(/uniqIf\(.*\) as (\w+)/g)].map(([, alias]) => alias)
      if (counts.length < 2) continue
      multiCount++
      for (const count of counts) {
        expect(query, `${insight.name} / ${count}`).toContain(
          `if(${count} >= 5 or country = 'unknown', ${count}, null)`,
        )
      }
    }
    expect(multiCount).toBeGreaterThan(0)
  })
})

describe("campaign dashboards", () => {
  it("apply the dashboard filters in every events scope, with an explicit default window", () => {
    let hogqlPanels = 0
    for (const dashboard of CAMPAIGN_DASHBOARDS) {
      for (const insight of dashboard.insights) {
        const source = insight.query.source as Json
        if (source.kind === "HogQLQuery") {
          hogqlPanels++
          const query = source.query as string
          expect(scopesWithoutFilters(query), insight.name).toEqual([])
          expect((source.filters as Json | undefined)?.dateRange, insight.name).toMatchObject({
            date_from: expect.any(String),
            date_to: null,
          })
          // A hard-coded window would override the dashboard's date range.
          expect(query, insight.name).not.toMatch(/now\(\)|interval/i)
        } else {
          expect(source.dateRange, insight.name).toMatchObject({ date_from: expect.any(String) })
        }
      }
    }
    expect(hogqlPanels).toBeGreaterThanOrEqual(5)
  })

  it("flags an events scope that skips the filters, a subquery included", () => {
    const referral = CAMPAIGN_DASHBOARDS.flatMap((d) => d.insights).find(
      (i) => i.name === "Invite visits and signups by day",
    )!
    const query = hogqlText(referral.query)
    expect(scopesWithoutFilters(query)).toEqual([])
    expect(scopesWithoutFilters(query.replace(" and {filters}", ""))).toHaveLength(1)
    expect(
      scopesWithoutFilters(
        "select a from (select b from events where event in ('x', 'y') and {filters}) " +
          "join (select c from events where event = 'z') using c",
      ),
    ).toHaveLength(1)
  })

  it("keep every ratio's properties on its numerator, within one stream", () => {
    let checked = 0
    for (const dashboard of CAMPAIGN_DASHBOARDS) {
      for (const insight of dashboard.insights) {
        const source = insight.query.source as Json
        if (source.kind === "HogQLQuery") {
          for (const { num, den } of ratiosOf(source.query as string)) {
            checked++
            expect(ratioProblem(num, den), insight.name).toBeNull()
          }
        }
        const formula = (source.trendsFilter as Json | undefined)?.formula
        if (formula) {
          // A formula's series share the dashboard filter, so each must carry the same props.
          const events = (source.series as Json[]).map((s) => String(s.event))
          for (const event of events) {
            checked++
            expect(CAMPAIGN_EVENT_PROPS[event], insight.name).toEqual(
              CAMPAIGN_EVENT_PROPS[events[0]],
            )
          }
        }
      }
    }
    expect(checked).toBeGreaterThanOrEqual(6)
  })

  it("rejects a ratio whose numerator lacks a denominator property", () => {
    expect(ratioProblem("campaign_invite_converted", "campaign_signup")).toMatch(
      "numerator lacks source, referred",
    )
    expect(ratioProblem("campaign_reserved", "campaign_access_granted")).toMatch("mixes")
    expect(ratioProblem("campaign_reserved", "campaign_reserve_attempted")).toBeNull()
  })

  it("names the properties of every campaign event, within the export's vocabulary", () => {
    const campaignEvents = [...KNOWN_EVENTS].filter((e) => e.startsWith("campaign_"))
    expect(Object.keys(CAMPAIGN_EVENT_PROPS).sort()).toEqual(campaignEvents.sort())
    const envelope = ["platform", "app_version", "metrics_environment"]
    for (const [event, props] of Object.entries(CAMPAIGN_EVENT_PROPS)) {
      if (!isPing(event)) continue
      expect(FORWARDED_EVENTS.has(event), event).toBe(true)
      for (const prop of props) {
        expect(envelope.includes(prop) || prop in FORWARDED_PROPS, `${event}.${prop}`).toBe(true)
      }
    }
  })

  it("quotes only campaign values the export or the facts forwarder can send", () => {
    // The facts forwarder's camps (launch-campaign-web src/api/campaignStatus.ts CAMP).
    const camps = new Set(["zkmoney", "invites"])
    const enums = [
      ...Object.values(FORWARDED_PROPS).flatMap((spec) =>
        spec.kind === "enum" ? [...spec.values] : [],
      ),
      ...[...ONBOARDING_EVENT_PROPS.values()].flatMap((props) =>
        Object.values(props).flatMap((spec) => (spec.kind === "enum" ? [...spec.values] : [])),
      ),
    ]
    for (const value of CAMPAIGN_VALUES) {
      expect(camps.has(value) || enums.includes(value), value).toBe(true)
    }
  })

  it("quotes only wallet values the export can send", () => {
    const enums = Object.values(FORWARDED_PROPS).flatMap((spec) =>
      spec.kind === "enum" ? [...spec.values] : [],
    )
    for (const value of WALLET_VALUES) expect(enums.includes(value), value).toBe(true)
  })

  it("quotes only onboarding values the export can send", () => {
    const enums = [...ONBOARDING_EVENT_PROPS.values()].flatMap((props) =>
      Object.values(props).flatMap((spec) => (spec.kind === "enum" ? [...spec.values] : [])),
    )
    for (const value of ONBOARDING_VALUES) expect(enums.includes(value), value).toBe(true)
  })

  it("puts every campaign event on a campaign panel", () => {
    const referenced = new Set<string>()
    for (const dashboard of CAMPAIGN_DASHBOARDS) {
      for (const insight of dashboard.insights) {
        walk(insight.query, (obj) => {
          if (obj.kind === "EventsNode") referenced.add(String(obj.event))
          if (obj.kind === "HogQLQuery") {
            for (const [, token] of String(obj.query).matchAll(/'([^']+)'/g)) referenced.add(token)
          }
        })
      }
    }
    const missing = Object.keys(CAMPAIGN_EVENT_PROPS).filter((e) => !referenced.has(e))
    expect(missing).toEqual([])
  })

  it("filters campaign pings only on values the export keeps", () => {
    for (const dashboard of CAMPAIGN_DASHBOARDS) {
      for (const insight of dashboard.insights) {
        walk(insight.query, (obj) => {
          if (obj.kind !== "EventsNode" || !isPing(String(obj.event))) return
          for (const filter of (obj.properties ?? []) as { key: string; value: unknown[] }[]) {
            const spec = FORWARDED_PROPS[filter.key]
            for (const value of filter.value) {
              const kept =
                spec?.kind === "bool"
                  ? typeof value === "boolean"
                  : spec?.kind === "enum" && typeof value === "string" && spec.values.has(value)
              expect(kept, `${insight.name}: ${filter.key}=${String(value)}`).toBe(true)
            }
          }
        })
      }
    }
  })

  it("keeps the hand-off stages apart and names the signup outcome", () => {
    const insights = CAMPAIGN_DASHBOARDS.flatMap((d) => d.insights)
    const health = insights.find((i) => i.name === "Hand-off health")!
    const query = hogqlText(health.query)
    for (const event of ["campaign_wallet_handoff", "handoff_received", "handoff_adopted"]) {
      expect(query).toContain(`'${event}'`)
    }
    // Counts side by side, never a ratio across the two apps.
    expect(query).not.toMatch(/round\(/)
    expect(health.description).toMatch(/None is a signup/)
    expect(health.description).toMatch(/no passkey_ceremony success/)
    expect(health.description).toMatch(/wallet_entered, entry=campaign/)
    const names = insights.map((i) => i.name)
    expect(names).toEqual(
      expect.arrayContaining([
        "Plain hand-off reasons",
        "Hand-off receipt rejections",
        "Tag switches by screen",
      ]),
    )
    // The launch panels were replaced, not renamed: no panel takes one over as a former name.
    const claimed = insights.flatMap((i) => [i.name, ...(i.formerNames ?? [])])
    for (const replaced of [
      "Earned entries seen",
      "Queue → granted → launch",
      "Queue views, grant views and launch clicks",
      "Reserve → granted → launch",
    ]) {
      expect(claimed).not.toContain(replaced)
    }
  })

  it.each(LEGACY_CAMPAIGN_SEEDS)(
    "migrates the campaign panels seeded at $commit in place",
    async ({ names, renamed, replaced, created }) => {
      let id = 1
      const dashboards: Json[] = []
      const insights: Json[] = []
      for (const [dashboard, insightNames] of Object.entries(names)) {
        const dashboardId = id++
        dashboards.push({ id: dashboardId, name: dashboard, tags: [SEED_TAG] })
        for (const name of insightNames) {
          insights.push({ id: id++, name, query: {}, tags: [SEED_TAG], dashboards: [dashboardId] })
        }
      }
      const server = fakeServer({ dashboards, insights })
      const summary = await runSeed(target(server.fetchFn), { dashboards: CAMPAIGN_DASHBOARDS })
      const of = (kind: string) => summary.actions.filter((a) => a.kind === kind)
      expect(Object.fromEntries(of("rename").map((a) => [a.from, a.name]))).toEqual(renamed)
      expect(of("orphan").map((a) => a.name)).toEqual(replaced)
      expect(of("create").map((a) => a.name)).toEqual(created)
      expect(of("conflict")).toEqual([])
      // Every seeded insight keeps its ID and dashboard; the replaced ones wait for --prune.
      for (const row of insights) {
        const live = server.state.insights.find((r) => r.id === row.id)!
        expect(live.deleted).toBeUndefined()
        expect(live.dashboards).toEqual(row.dashboards)
      }
      const again = await runSeed(target(server.fetchFn), { dashboards: CAMPAIGN_DASHBOARDS })
      expect(again.actions.filter((a) => a.kind !== "unchanged" && a.kind !== "orphan")).toEqual([])
    },
  )

  it("counts in-app escapes from the card, the marked landing views and both marked reservations", () => {
    const escapes = CAMPAIGN_DASHBOARDS.flatMap((d) => d.insights).find(
      (i) => i.name === "In-app browser escapes",
    )!
    const series = (escapes.query.source as Json).series as Json[]
    expect(
      series.map((s) => [s.event, s.math, s.properties as { key: string; value: unknown[] }[]]),
    ).toEqual([
      [
        "campaign_in_app_shown",
        "total",
        [expect.objectContaining({ key: "when", value: ["up_front"] })],
      ],
      [
        "campaign_landing_view",
        "total",
        [expect.objectContaining({ key: "via", value: ["in_app_card"] })],
      ],
      [
        "campaign_reserved",
        "total",
        [expect.objectContaining({ key: "via", value: ["in_app_card"] })],
      ],
    ])
  })

  it("counts the laptop help card's shows, taps, answers and phone arrivals", () => {
    const insights = CAMPAIGN_DASHBOARDS.flatMap((d) => d.insights)
    const source = (name: string) => insights.find((i) => i.name === name)!.query.source as Json
    const breakdowns = (name: string) =>
      ((source(name).breakdownFilter as Json).breakdowns as Json[]).map((b) => b.property)
    const events = (name: string) =>
      (source(name).series as Json[]).map((s) => [
        s.event,
        s.math,
        ((s.properties as { key: string; value: unknown[] }[] | undefined) ?? []).map((p) => [
          p.key,
          p.value,
        ]),
      ])
    expect(events("Laptop help cards shown")).toEqual([["campaign_phone_help_shown", "total", []]])
    expect(breakdowns("Laptop help cards shown")).toEqual(["sheet_open"])
    expect(events("Laptop help card taps")).toEqual([["campaign_phone_help_exit", "total", []]])
    expect(breakdowns("Laptop help card taps")).toEqual(["control"])
    expect(events("Why laptop sheets close")).toEqual([["campaign_phone_help_answer", "total", []]])
    expect(breakdowns("Why laptop sheets close")).toEqual(["close_answer"])
    expect(events("Phone link arrivals")).toEqual([
      ["campaign_landing_view", "total", [["via", ["phone_link"]]]],
      ["campaign_reserved", "total", [["via", ["phone_link"]]]],
    ])
  })

  it("never describes an aggregate count as a per-person conversion window", () => {
    for (const dashboard of CAMPAIGN_DASHBOARDS) {
      for (const text of [dashboard.description, ...dashboard.insights.map((i) => i.description)]) {
        expect(text).not.toMatch(/within \d+ days?/i)
      }
    }
  })
})
