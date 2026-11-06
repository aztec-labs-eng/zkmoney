import { describe, expect, it } from "vitest"

import type { FetchLike } from "../../src/posthog/forwarder.js"
import { migrationFactsEvent, readMigrationFacts } from "../../src/posthog/migrationFacts.js"
import { parseMigrationFactsArgs } from "../../src/posthog/migrationFactsCli.js"

const END = 1793923200 // 2026-11-06T00:00:00Z, the end of 2026-11-05.
const DAY_AGO = END - 86400

const sample = (value: number, metric: Record<string, string> = {}) => ({
  metric,
  value: [END, String(value)],
})
const token = (symbol: string, env?: string) => ({
  oxide_l1_observer_token_symbol: symbol,
  ...(env ? { deployment_environment_name: env } : {}),
})

const ESCROW = [
  sample(15560.5, token("DAI", "prod")),
  sample(32408.5, token("DAI", "v6-prod")),
  sample(12988.5, token("sUSDS", "v6-prod")),
]
const COUNT = [sample(263)]
const VOLUME = [sample(27643.5, token("DAI")), sample(6324, token("sUSDS"))]

interface Answers {
  escrow?: unknown[]
  count?: unknown[]
  countDayAgo?: unknown[]
  volume?: unknown[]
  volumeDayAgo?: unknown[]
}

/** Answers each PromQL query the way Prometheus does, keyed by metric and evaluation time. */
function grafana(answers: Answers) {
  const urls: string[] = []
  const fetchFn: FetchLike = async (url) => {
    urls.push(String(url))
    const params = new URL(String(url)).searchParams
    const query = params.get("query") ?? ""
    const dayAgo = Number(params.get("time")) === DAY_AGO
    const result = query.includes("escrow_balance")
      ? answers.escrow
      : query.includes("migration_count")
      ? dayAgo
        ? answers.countDayAgo
        : answers.count
      : dayAgo
      ? answers.volumeDayAgo
      : answers.volume
    return { ok: true, status: 200, json: async () => ({ data: { result: result ?? [] } }) }
  }
  return { source: { url: "https://grafana.test", token: "t", fetchFn }, urls }
}

const ALL: Answers = {
  escrow: ESCROW,
  count: COUNT,
  countDayAgo: [sample(245)],
  volume: VOLUME,
  volumeDayAgo: [sample(27000.5, token("DAI")), sample(6000, token("sUSDS"))],
}

describe("readMigrationFacts", () => {
  it("reports the day's balances, totals and 24-hour changes", async () => {
    const { source } = grafana(ALL)
    expect(await readMigrationFacts(source, "2026-11-05")).toEqual({
      v5_escrow_dai: 15560.5,
      v6_escrow_dai: 32408.5,
      v6_escrow_susds: 12988.5,
      migrations_total: 263,
      migrations_24h: 18,
      migrated_dai_total: 27643.5,
      migrated_dai_24h: 643,
      migrated_susds_total: 6324,
      migrated_susds_24h: 324,
    })
  })

  it("counts a series that started that day as all of its total", async () => {
    const { source } = grafana({ ...ALL, countDayAgo: [], volumeDayAgo: [] })
    const facts = await readMigrationFacts(source, "2026-11-05")
    expect(facts.migrations_24h).toBe(263)
    expect(facts.migrated_susds_24h).toBe(6324)
  })

  it("leaves out a change when the observer's counter went down", async () => {
    const { source } = grafana({ ...ALL, countDayAgo: [sample(300)] })
    const facts = await readMigrationFacts(source, "2026-11-05")
    expect(facts).not.toHaveProperty("migrations_24h")
    expect(facts.migrations_total).toBe(263)
  })

  it("leaves out a token with no data", async () => {
    const { source } = grafana({ ...ALL, escrow: ESCROW.slice(0, 2), volume: VOLUME.slice(0, 1) })
    const facts = await readMigrationFacts(source, "2026-11-05")
    expect(facts).not.toHaveProperty("v6_escrow_susds")
    expect(facts).not.toHaveProperty("migrated_susds_total")
  })

  it.each([
    ["the v5 escrow", { ...ALL, escrow: ESCROW.slice(1) }],
    ["the migration count", { ...ALL, count: [] }],
  ])("fails without %s", async (_name, answers) => {
    await expect(readMigrationFacts(grafana(answers).source, "2026-11-05")).rejects.toThrow(
      "reported for 2026-11-05",
    )
  })

  it("fails when Grafana refuses the query", async () => {
    const fetchFn: FetchLike = async () => ({ ok: false, status: 403 })
    await expect(
      readMigrationFacts({ url: "https://grafana.test", token: "t", fetchFn }, "2026-11-05"),
    ).rejects.toThrow("status 403")
  })
})

describe("migrationFactsEvent", () => {
  it("stamps the event inside its day, under a constant id", () => {
    const event = migrationFactsEvent("2026-11-05", { migrations_total: 263 })
    expect(event).toMatchObject({
      event: "migration_facts",
      distinctId: "migration",
      timestamp: "2026-11-05T23:59:59.000Z",
      properties: { migrations_total: 263 },
    })
  })

  it("keeps one uuid per day, so a resend counts once", () => {
    const uuid = (day: string) => migrationFactsEvent(day, {}).uuid
    expect(uuid("2026-11-05")).toBe(uuid("2026-11-05"))
    expect(uuid("2026-11-05")).not.toBe(uuid("2026-11-04"))
    expect(uuid("2026-11-05")).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    )
  })
})

describe("parseMigrationFactsArgs", () => {
  const now = new Date("2026-11-06T00:30:00Z")

  it("defaults to yesterday, UTC", () => {
    expect(parseMigrationFactsArgs([], now)).toEqual({
      day: "2026-11-05",
      backfill: false,
      dry: false,
    })
  })

  it("treats a named day as a backfill", () => {
    expect(parseMigrationFactsArgs(["--date", "2026-10-30", "--dry"], now)).toEqual({
      day: "2026-10-30",
      backfill: true,
      dry: true,
    })
  })

  it.each([[["--date", "yesterday"]], [["--nope"]]])("rejects %j", (argv) => {
    expect(() => parseMigrationFactsArgs(argv, now)).toThrow()
  })
})
