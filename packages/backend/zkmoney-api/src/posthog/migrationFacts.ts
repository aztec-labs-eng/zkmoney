/**
 * One `migration_facts` event per UTC day: the L1 observer's portal and migration totals, read from
 * the shared Grafana's Prometheus. Totals of public chain data under a constant distinct id, so
 * nothing ties to a person or joins the wallet's events.
 */
import { createHash } from "node:crypto"

import type { FetchLike, PosthogEvent } from "./forwarder.js"

export const MIGRATION_FACTS_EVENT = "migration_facts"

const DAY_MS = 86_400_000
const DATASOURCE = "spartan-metrics-prometheus"
const V5_ENV = "prod"
const V6_ENV = "v6-prod"

const ESCROW_QUERY = `max by (deployment_environment_name, oxide_l1_observer_token_symbol) (oxide_l1_observer_portal_escrow_balance{deployment_environment_name=~"${V5_ENV}|${V6_ENV}"})`
// Summed over the v5 portal's exit flows, as the daily digest does.
const COUNT_QUERY = `sum(max by (oxide_l1_observer_migration_flow) (oxide_l1_observer_migration_count{deployment_environment_name="${V6_ENV}"}))`
const VOLUME_QUERY = `sum by (oxide_l1_observer_token_symbol) (max by (oxide_l1_observer_token_symbol, oxide_l1_observer_migration_flow) (oxide_l1_observer_migration_volume{deployment_environment_name="${V6_ENV}"}))`

export interface GrafanaSource {
  url: string
  token: string
  fetchFn?: FetchLike
}

interface Sample {
  metric: Record<string, string>
  value: [number, string]
}

async function instantQuery(source: GrafanaSource, query: string, at: Date): Promise<Sample[]> {
  const params = new URLSearchParams({ query, time: String(at.getTime() / 1000) })
  const res = await (source.fetchFn ?? fetch)(
    `${source.url}/api/datasources/proxy/uid/${DATASOURCE}/api/v1/query?${params}`,
    {
      headers: { authorization: `Bearer ${source.token}` },
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    },
  )
  if (!res.ok) throw new Error(`Grafana query failed with status ${res.status}`)
  const body = (await res.json?.()) as { data?: { result?: Sample[] } } | undefined
  if (!Array.isArray(body?.data?.result)) throw new Error("Grafana query returned no result")
  return body.data.result
}

const bySymbol = (samples: Sample[], symbol: string, env?: string) => {
  const sample = samples.find(
    (s) =>
      s.metric.oxide_l1_observer_token_symbol === symbol &&
      (!env || s.metric.deployment_environment_name === env),
  )
  return sample ? Number(sample.value[1]) : undefined
}

/** Absent when the observer's counter went down, because a reset makes the difference meaningless. */
const dayDelta = (now: number, dayAgo: number) => (now >= dayAgo ? now - dayAgo : undefined)

/**
 * The totals at the end of a UTC day, passed as YYYY-MM-DD. Reads a fixed instant, so a rerun gets
 * the same values. Throws without the v5 escrow or the migration count, the two facts every panel
 * needs, so the job fails visibly instead of drawing a gap.
 */
export async function readMigrationFacts(
  source: GrafanaSource,
  day: string,
): Promise<Record<string, number>> {
  const end = new Date(Date.parse(`${day}T00:00:00Z`) + DAY_MS)
  const dayAgo = new Date(end.getTime() - DAY_MS)
  const [escrow, count, countDayAgo, volume, volumeDayAgo] = await Promise.all([
    instantQuery(source, ESCROW_QUERY, end),
    instantQuery(source, COUNT_QUERY, end),
    instantQuery(source, COUNT_QUERY, dayAgo),
    instantQuery(source, VOLUME_QUERY, end),
    instantQuery(source, VOLUME_QUERY, dayAgo),
  ])

  const v5EscrowDai = bySymbol(escrow, "DAI", V5_ENV)
  if (v5EscrowDai === undefined) throw new Error(`No v5 escrow reported for ${day}`)
  if (!count[0]) throw new Error(`No migration count reported for ${day}`)
  const migrations = Number(count[0].value[1])

  const facts: Record<string, number | undefined> = {
    v5_escrow_dai: v5EscrowDai,
    v6_escrow_dai: bySymbol(escrow, "DAI", V6_ENV),
    v6_escrow_susds: bySymbol(escrow, "sUSDS", V6_ENV),
    migrations_total: migrations,
    // A series absent a day earlier started inside the window, so its whole total is that day's.
    migrations_24h: dayDelta(migrations, Number(countDayAgo[0]?.value[1] ?? 0)),
  }
  for (const [symbol, key] of [
    ["DAI", "dai"],
    ["sUSDS", "susds"],
  ]) {
    const total = bySymbol(volume, symbol)
    if (total === undefined) continue
    facts[`migrated_${key}_total`] = total
    facts[`migrated_${key}_24h`] = dayDelta(total, bySymbol(volumeDayAgo, symbol) ?? 0)
  }
  return Object.fromEntries(
    Object.entries(facts).filter((entry): entry is [string, number] => entry[1] !== undefined),
  )
}

/** The same uuid for the same day, because PostHog merges a resend with the same uuid and time. */
function dayUuid(day: string): string {
  const bytes = createHash("sha256")
    .update(`${MIGRATION_FACTS_EVENT}:${day}`)
    .digest()
    .subarray(0, 16)
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  return bytes.toString("hex").replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-")
}

/** Stamped inside the day it covers, so a daily chart draws it on that day. */
export const migrationFactsEvent = (day: string, facts: Record<string, number>): PosthogEvent => ({
  uuid: dayUuid(day),
  event: MIGRATION_FACTS_EVENT,
  distinctId: "migration",
  timestamp: `${day}T23:59:59.000Z`,
  properties: facts,
})
