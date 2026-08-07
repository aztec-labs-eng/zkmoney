#!/usr/bin/env node
// Provision the "zk.money Usage Metrics" collection in Metabase via the REST API
// (Metabase OSS has no file-based provisioning; serialization is a paid feature).
//
// Usage:
//   MB_HOST=http://localhost:3001 MB_USER=admin@zk.money MB_PASSWORD=... \
//   ZKMONEY_DB_HOST=host.docker.internal ZKMONEY_DB_PORT=5432 ZKMONEY_DB_NAME=zkmoney \
//   ZKMONEY_DB_USER=zkmoney_reporting ZKMONEY_DB_PASSWORD=... \
//   node provision.mjs
//
// Pass MB_DATABASE_ID to reuse an existing Metabase database connection instead of
// creating one. Targets the Metabase v0.52 API. Idempotence: aborts if the
// collection already exists — delete it (archive) to re-provision.

const HOST = process.env.MB_HOST ?? "http://localhost:3001"
const COLLECTION = "zk.money Usage Metrics"

let session
async function api(method, path, body) {
  const res = await fetch(`${HOST}/api${path}`, {
    method,
    headers: { "content-type": "application/json", ...(session ? { "x-metabase-session": session } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status}: ${await res.text()}`)
  return res.status === 204 ? null : res.json()
}

async function login() {
  const { id } = await api("POST", "/session", {
    username: process.env.MB_USER,
    password: process.env.MB_PASSWORD,
  })
  session = id
}

async function ensureDatabase() {
  if (process.env.MB_DATABASE_ID) return Number(process.env.MB_DATABASE_ID)
  const db = await api("POST", "/database", {
    engine: "postgres",
    name: "zkmoney-api (reporting)",
    details: {
      host: process.env.ZKMONEY_DB_HOST,
      port: Number(process.env.ZKMONEY_DB_PORT ?? 5432),
      dbname: process.env.ZKMONEY_DB_NAME,
      user: process.env.ZKMONEY_DB_USER,
      password: process.env.ZKMONEY_DB_PASSWORD,
      ssl: true,
      "ssl-mode": "require",
      "tunnel-enabled": false,
    },
  })
  await api("POST", `/database/${db.id}/sync_schema`)
  process.stdout.write("syncing schema")
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 2000))
    process.stdout.write(".")
    const meta = await api("GET", `/database/${db.id}/metadata`)
    if (meta.tables?.some((t) => t.name === "events" && t.fields?.length)) break
  }
  console.log(" done")
  return db.id
}

// table.column → field id, for field-filter template tags.
async function fieldIds(dbId) {
  const meta = await api("GET", `/database/${dbId}/metadata`)
  const ids = {}
  for (const t of meta.tables ?? [])
    for (const f of t.fields ?? []) ids[`${t.name}.${f.name}`] = f.id
  return ids
}

/* ---------------- card definitions ----------------
   {{created_at}} / {{week}} are FIELD FILTERS (date widgets, mapped to real field ids
   at create time); {{platform}} / {{app_version}} are optional text variables inside
   [[ ]] blocks, so "no value" means "all". */

const FILTERS = " [[AND platform = {{platform}}]] [[AND app_version = {{app_version}}]]"

const CARDS = [
  // -------- 1 Overview --------
  {
    dash: "1 Overview", name: "Monthly active users", display: "smartscalar",
    pos: { row: 0, col: 0, w: 4, h: 4 },
    description: "Unique anonymous ids. Web session_id is per-tab — lower bound until a stable install id ships.",
    tags: { created_at: "events.created_at", platform: true, app_version: true },
    sql: `SELECT date_trunc('week', created_at) AS week, count(DISTINCT session_id) AS mau
FROM events WHERE {{created_at}}${FILTERS} GROUP BY 1 ORDER BY 1`,
  },
  {
    dash: "1 Overview", name: "New users activated", display: "smartscalar",
    pos: { row: 0, col: 4, w: 4, h: 4 },
    tags: { created_at: "events.created_at", platform: true, app_version: true },
    sql: `SELECT date_trunc('week', created_at) AS week, count(*) AS activated
FROM events WHERE {{created_at}} AND event = 'onboarding_completed'${FILTERS} GROUP BY 1 ORDER BY 1`,
  },
  {
    dash: "1 Overview", name: "Payments completed", display: "smartscalar",
    pos: { row: 0, col: 8, w: 4, h: 4 },
    tags: { created_at: "events.created_at", platform: true, app_version: true },
    sql: `SELECT date_trunc('week', created_at) AS week, count(*) AS payments
FROM events WHERE {{created_at}} AND event = 'send_submitted'${FILTERS} GROUP BY 1 ORDER BY 1`,
  },
  {
    dash: "1 Overview", name: "Median confirm → mined (s)", display: "scalar",
    pos: { row: 0, col: 12, w: 4, h: 4 },
    tags: { created_at: "events.created_at", platform: true, app_version: true },
    sql: `SELECT round(percentile_cont(0.5) WITHIN GROUP (ORDER BY (payload->>'duration_ms')::numeric) / 1000.0, 1)
FROM events WHERE {{created_at}} AND event = 'send_submitted'${FILTERS}`,
  },
  {
    dash: "1 Overview", name: "Paylink claim rate (%)", display: "scalar",
    pos: { row: 0, col: 16, w: 4, h: 4 },
    description: "claimed ÷ created from the k-anonymous weekly view (k=5 suppression applies).",
    tags: { week: "paylink_funnel_weekly.week" },
    sql: `SELECT round(100.0 * sum(paylinks) FILTER (WHERE stage = 'claimed')
  / NULLIF(sum(paylinks) FILTER (WHERE stage = 'created'), 0))
FROM paylink_funnel_weekly WHERE {{week}}`,
  },
  {
    dash: "1 Overview", name: "PXE boot success (%)", display: "scalar",
    pos: { row: 0, col: 20, w: 4, h: 4 },
    description: "ALERT: set a Metabase alert on this question — notify when below 98.",
    tags: { created_at: "events.created_at", platform: true, app_version: true },
    sql: `SELECT round(100.0 * count(*) FILTER (WHERE event = 'pxe_boot_completed') / NULLIF(count(*), 0), 1)
FROM events WHERE {{created_at}} AND event IN ('pxe_boot_completed', 'pxe_boot_failed')${FILTERS}`,
  },
  {
    dash: "1 Overview", name: "Weekly active users", display: "line",
    pos: { row: 4, col: 0, w: 16, h: 8 },
    tags: { created_at: "events.created_at", platform: true, app_version: true },
    sql: `SELECT date_trunc('week', created_at) AS week, count(DISTINCT session_id) AS wau
FROM events WHERE {{created_at}}${FILTERS} GROUP BY 1 ORDER BY 1`,
  },
  {
    dash: "1 Overview", name: "Activation by week and platform", display: "line",
    pos: { row: 4, col: 16, w: 8, h: 8 },
    tags: { created_at: "events.created_at", app_version: true },
    sql: `SELECT date_trunc('week', created_at) AS week, platform, count(*) AS activated
FROM events WHERE {{created_at}} AND event = 'onboarding_completed' [[AND app_version = {{app_version}}]]
GROUP BY 1, 2 ORDER BY 1`,
  },

  // -------- 2 Onboarding --------
  {
    dash: "2 Onboarding", name: "Onboarding funnel", display: "funnel",
    pos: { row: 0, col: 0, w: 14, h: 8 },
    description: "Session-scoped, presence-based: the UI cannot reach a later step without the earlier one in the same session.",
    tags: { created_at: "events.created_at", platform: true, app_version: true },
    sql: `WITH s AS (
  SELECT session_id,
    bool_or(event = 'onboarding_started')          AS s1,
    bool_or(event = 'onboarding_signin_completed') AS s2,
    bool_or(event = 'onboarding_account_created')  AS s3,
    bool_or(event = 'onboarding_tag_claimed')      AS s4,
    bool_or(event = 'onboarding_email_step')       AS s5,
    bool_or(event = 'onboarding_completed')        AS s6
  FROM events WHERE {{created_at}} AND event LIKE 'onboarding%'${FILTERS}
  GROUP BY session_id)
SELECT v.step, count(*) FILTER (WHERE v.hit) AS sessions
FROM s CROSS JOIN LATERAL (VALUES
  ('onboarding_started', 1, s1), ('signin_completed', 2, s2), ('account_created', 3, s3),
  ('tag_claimed', 4, s4), ('email_step', 5, s5), ('completed', 6, s6)) AS v(step, ord, hit)
GROUP BY v.step, v.ord ORDER BY v.ord`,
  },
  {
    dash: "2 Onboarding", name: "Tag-claim stage p50 (ms)", display: "row",
    pos: { row: 0, col: 14, w: 10, h: 8 },
    tags: { created_at: "events.created_at" },
    sql: `SELECT payload->>'stage' AS stage,
  round(percentile_cont(0.5) WITHIN GROUP (ORDER BY (payload->>'prev_stage_ms')::numeric)) AS p50_ms
FROM events WHERE {{created_at}} AND event = 'onboarding_oxide_stage'
GROUP BY 1 ORDER BY array_position(ARRAY['claim','sponsor','bundle','receipt','verify'], payload->>'stage')`,
  },
  {
    dash: "2 Onboarding", name: "Onboarding failures by code", display: "row",
    pos: { row: 8, col: 0, w: 10, h: 8 },
    tags: { created_at: "events.created_at" },
    sql: `SELECT payload->>'code' AS code, count(*) AS failures
FROM events WHERE {{created_at}} AND event = 'action_failed'
  AND payload->>'action' IN ('signin', 'create_account', 'reuse_account')
GROUP BY 1 ORDER BY 2 DESC`,
  },
  {
    dash: "2 Onboarding", name: "Completion rate by week (%)", display: "line",
    pos: { row: 8, col: 10, w: 7, h: 8 },
    tags: { created_at: "events.created_at", platform: true },
    sql: `SELECT date_trunc('week', created_at) AS week,
  round(100.0 * count(DISTINCT session_id) FILTER (WHERE event = 'onboarding_completed')
    / NULLIF(count(DISTINCT session_id) FILTER (WHERE event = 'onboarding_started'), 0)) AS completion_pct
FROM events WHERE {{created_at}} AND event IN ('onboarding_started', 'onboarding_completed') [[AND platform = {{platform}}]]
GROUP BY 1 ORDER BY 1`,
  },
  {
    dash: "2 Onboarding", name: "Onboarding duration p50/p90 (s)", display: "line",
    pos: { row: 8, col: 17, w: 7, h: 8 },
    tags: { created_at: "events.created_at" },
    sql: `SELECT date_trunc('week', created_at) AS week,
  round(percentile_cont(0.5) WITHIN GROUP (ORDER BY (payload->>'total_duration_ms')::numeric) / 1000.0) AS p50_s,
  round(percentile_cont(0.9) WITHIN GROUP (ORDER BY (payload->>'total_duration_ms')::numeric) / 1000.0) AS p90_s
FROM events WHERE {{created_at}} AND event = 'onboarding_completed'
GROUP BY 1 ORDER BY 1`,
  },

  // -------- 3 Paylinks --------
  {
    dash: "3 Paylinks", name: "Created vs claimed, weekly", display: "line",
    pos: { row: 0, col: 0, w: 12, h: 8 },
    description: "k=5 suppression: under-floor weeks are absent, not zero — gaps are suppression, not outages.",
    tags: { week: "paylink_funnel_weekly.week" },
    sql: `SELECT week, stage, sum(paylinks) AS paylinks
FROM paylink_funnel_weekly WHERE {{week}} AND stage IN ('created', 'claimed')
GROUP BY 1, 2 ORDER BY 1`,
  },
  {
    dash: "3 Paylinks", name: "Time to claim", display: "bar",
    pos: { row: 0, col: 12, w: 6, h: 8 },
    description: "same_hour is the honest fastest bucket — hour truncation gives ±1h resolution by design.",
    tags: { week: "paylink_time_to_claim_weekly.week" },
    sql: `SELECT bucket, sum(paylinks) AS paylinks
FROM paylink_time_to_claim_weekly WHERE {{week}} GROUP BY bucket
ORDER BY array_position(ARRAY['same_hour','1-24h','1-3d','3-7d','>7d','out_of_order'], bucket)`,
  },
  {
    dash: "3 Paylinks", name: "Amount ranges (created)", display: "bar",
    pos: { row: 0, col: 18, w: 6, h: 8 },
    tags: { week: "paylink_funnel_weekly.week" },
    sql: `SELECT amount_bucket, sum(paylinks) AS paylinks
FROM paylink_funnel_weekly WHERE {{week}} AND stage = 'created' GROUP BY amount_bucket
ORDER BY array_position(ARRAY['<5','<10','<50','<100','<500','<1k','>=1k'], amount_bucket)`,
  },
  {
    dash: "3 Paylinks", name: "Expired links, weekly", display: "bar",
    pos: { row: 8, col: 0, w: 12, h: 7 },
    tags: { week: "paylink_expired_weekly.week" },
    sql: `SELECT week, sum(paylinks) AS expired FROM paylink_expired_weekly WHERE {{week}} GROUP BY 1 ORDER BY 1`,
  },
  {
    dash: "3 Paylinks", name: "Orphan claims", display: "scalar",
    pos: { row: 8, col: 12, w: 6, h: 7 },
    description: "Claims whose creator never consented — a two-device funnel multiplies two opt-in rates; expected > 0.",
    tags: { week: "paylink_orphan_claims_weekly.week" },
    sql: `SELECT COALESCE(sum(paylinks), 0) FROM paylink_orphan_claims_weekly WHERE {{week}}`,
  },
  {
    dash: "3 Paylinks", name: "Poisoning monitor", display: "scalar",
    pos: { row: 8, col: 18, w: 6, h: 7 },
    description: "ALERT: set a Metabase alert on this question — notify when above 0. Contradictory rows per pid+stage; the unauthenticated ingest route makes fabricated pre-inserts possible, this makes them visible.",
    tags: { week: "paylink_conflicts_weekly.week" },
    sql: `SELECT COALESCE(sum(conflicting_pid_stages), 0) FROM paylink_conflicts_weekly WHERE {{week}}`,
  },
]

/* ---------------- provisioning ---------------- */

function templateTags(def, ids) {
  const tags = {}
  for (const [name, spec] of Object.entries(def.tags ?? {})) {
    if (spec === true) {
      tags[name] = { id: crypto.randomUUID(), name, "display-name": name, type: "text", required: false }
    } else {
      const fieldId = ids[spec]
      if (!fieldId) throw new Error(`field ${spec} not found — did schema sync finish?`)
      tags[name] = {
        id: crypto.randomUUID(), name, "display-name": name,
        type: "dimension", dimension: ["field", fieldId, null],
        "widget-type": "date/all-options", required: false,
      }
    }
  }
  return tags
}

async function main() {
  for (const k of ["MB_USER", "MB_PASSWORD"]) if (!process.env[k]) throw new Error(`missing env ${k}`)
  await login()

  const existing = await api("GET", "/collection")
  if (existing.some((c) => c.name === COLLECTION && !c.archived)) {
    throw new Error(`collection "${COLLECTION}" already exists — archive it to re-provision`)
  }

  const dbId = await ensureDatabase()
  const ids = await fieldIds(dbId)
  const coll = await api("POST", "/collection", { name: COLLECTION, description: "Provisioned by docs/metrics/metabase/provision.mjs" })

  const byDash = new Map()
  for (const def of CARDS) {
    const card = await api("POST", "/card", {
      name: def.name,
      description: def.description ?? null,
      collection_id: coll.id,
      display: def.display,
      visualization_settings: def.display === "progress" ? { "progress.goal": def.goal } : {},
      dataset_query: {
        type: "native",
        database: dbId,
        native: { query: def.sql, "template-tags": templateTags(def, ids) },
      },
    })
    console.log(`card: ${def.name} (#${card.id})`)
    if (!byDash.has(def.dash)) byDash.set(def.dash, [])
    byDash.get(def.dash).push({ def, card })
  }

  for (const [dashName, cards] of byDash) {
    const dash = await api("POST", "/dashboard", { name: dashName, collection_id: coll.id })
    const parameters = [
      { id: "datefilter", name: "Date", slug: "date", type: "date/all-options", sectionId: "date" },
      { id: "platformf", name: "Platform", slug: "platform", type: "string/=", sectionId: "string" },
      { id: "appverf", name: "App version", slug: "app_version", type: "string/=", sectionId: "string" },
    ]
    const dashcards = cards.map(({ def, card }, i) => {
      const mappings = []
      for (const [name, spec] of Object.entries(def.tags ?? {})) {
        if (spec === true) {
          const pid = name === "platform" ? "platformf" : "appverf"
          mappings.push({ parameter_id: pid, card_id: card.id, target: ["variable", ["template-tag", name]] })
        } else {
          mappings.push({ parameter_id: "datefilter", card_id: card.id, target: ["dimension", ["template-tag", name]] })
        }
      }
      return {
        id: -(i + 1), card_id: card.id,
        row: def.pos.row, col: def.pos.col, size_x: def.pos.w, size_y: def.pos.h,
        parameter_mappings: mappings,
      }
    })
    await api("PUT", `/dashboard/${dash.id}`, { parameters, dashcards })
    console.log(`dashboard: ${dashName} (#${dash.id}, ${cards.length} cards)`)
  }

  console.log(`\ndone → ${HOST}/collection/${coll.id}`)
  console.log("next: set the two alerts (Poisoning monitor > 0, PXE boot success < 98) and the Monday dashboard subscription — see README.")
}

main().catch((e) => { console.error(e.message ?? e); process.exit(1) })
