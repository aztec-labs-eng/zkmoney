import type { BrowserContext, Route } from "@playwright/test"
import type {
  CloudConsoleEnvironment,
  CloudConsoleErrorReportDetail,
  CloudConsoleQuery,
  CloudConsoleSourceDescriptor,
} from "@obsidion/core/types"

export const source: CloudConsoleSourceDescriptor = {
  id: "error-reports",
  label: "Error reports · Postgres",
  kind: "error-report",
  filters: ["from", "to", "platform", "appVersion", "context", "reportId", "search"],
  capabilities: { list: true, get: true, summarize: true, search: true },
}
export const secondSource: CloudConsoleSourceDescriptor = {
  id: "service-events",
  label: "Service events · Fixture",
  kind: "service-event",
  filters: ["from", "to"],
  capabilities: { list: true, get: true, summarize: false, search: false },
}
export const sha = "c2d73f45ec9bd020976f002eedcb8a1aad777123"
export const rawTitle = "<script>window.reportExecuted=true</script>🧪".padEnd(128, "界")
export const rawMessage = "Unicode café 漢字 🧪\n[link](javascript:alert(1)) ".padEnd(2048, "m")
export const rawDetail = "<img src=x onerror=window.reportExecuted=true>\nStack line 2\n".padEnd(
  10_000,
  "終",
)
export function record(
  environment: string,
  id = "9223372036854775807",
): CloudConsoleErrorReportDetail {
  return {
    environment,
    sourceId: source.id,
    id,
    kind: "error-report",
    title: `${environment} · Failed to load wallet`,
    message: "Could not load the selected account. Try again.",
    detail:
      "Error: account unavailable\n  at loadWallet (wallet.ts:142:9)\n  at restoreSession (session.ts:71:3)",
    context: "wallet-init",
    platform: "web-wallet",
    appVersion: sha,
    timestamp: "2026-09-11T10:24:33.123456Z",
    metadata: {
      sessionId: "fixture-report-stream",
      userAgent: "Fixture browser",
      reportEnvironment: environment,
    },
  }
}
export type Call = {
  environment?: string
  sourceId?: string
  action: string
  query: CloudConsoleQuery
  method: string
  url: string
  headers: Record<string, string>
}
export type FixtureOptions = {
  environments?: CloudConsoleEnvironment[]
  rows?: Record<string, CloudConsoleErrorReportDetail[]>
  failure?: (call: Call) => { status: number; error: string } | undefined
  delay?: (call: Call) => Promise<void> | undefined
  partial?: boolean
  asOf?: string
  sessionFailure?: number
  sessionExpiresAt?: string
}
export async function fixture(context: BrowserContext, options: FixtureOptions = {}) {
  const calls: Call[] = []
  let sequence = 0
  const environments = options.environments ?? [
    {
      id: "production",
      label: "Production",
      availability: "ready",
      sources: [source, secondSource],
    },
    { id: "staging", label: "Staging", availability: "ready", sources: [source, secondSource] },
    { id: "preview-eu", label: "Preview EU", availability: "ready", sources: [source] },
  ]
  const rows =
    options.rows ??
    Object.fromEntries(
      environments.map((environment) => [
        environment.id,
        [
          record(environment.id),
          {
            ...record(environment.id, "42"),
            title: `${environment.id} · Request timed out`,
            context: null,
            platform: null,
            appVersion: null,
            timestamp: "2026-09-10T09:10:00.000001Z",
          },
        ],
      ]),
    )
  const fulfill = async (route: Route, body: unknown, status = 200) => {
    await route
      .fulfill({ status, contentType: "application/json", body: JSON.stringify(body) })
      .catch(() => undefined)
  }
  await context.route("**/api/v1/**", async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const match =
      /^\/api\/v1\/environments\/([^/]+)\/sources(?:\/([^/]+)\/(records|search|summary)(?:\/([^/]+))?)?$/.exec(
        url.pathname,
      )
    const [environment, sourceId, operation, id] =
      match?.slice(1).map((part) => part && decodeURIComponent(part)) ?? []
    const query =
      request.method() === "POST"
        ? (request.postDataJSON() as CloudConsoleQuery)
        : (Object.fromEntries(url.searchParams) as CloudConsoleQuery)
    const action = id
      ? "detail"
      : operation ?? (match ? "sources" : url.pathname.split("/").at(-1)!)
    const call: Call = {
      environment,
      sourceId,
      action,
      query,
      method: request.method(),
      url: request.url(),
      headers: request.headers(),
    }
    calls.push(call)
    if (options.delay) await options.delay(call)
    const failure = options.failure?.(call)
    if (failure) {
      await fulfill(route, { error: failure.error }, failure.status)
      return
    }
    if (action === "session") {
      await fulfill(
        route,
        options.sessionFailure
          ? { error: options.sessionFailure === 403 ? "forbidden" : "unauthenticated" }
          : {
              subject: "fixture-staff",
              expiresAt: options.sessionExpiresAt ?? new Date(Date.now() + 3600_000).toISOString(),
              csrfToken: "fixture-csrf",
            },
        options.sessionFailure ?? 200,
      )
      return
    }
    if (action === "environments") {
      await fulfill(route, environments)
      return
    }
    const env = environments.find((item) => item.id === environment)
    if (!env || env.availability !== "ready") {
      await fulfill(route, { error: "unavailable" }, 503)
      return
    }
    if (action === "sources") {
      await fulfill(route, env.sources)
      return
    }
    let values = rows[environment!] ?? []
    if (sourceId === secondSource.id)
      values = values.map(
        (value) =>
          ({
            ...value,
            sourceId: secondSource.id,
            kind: "service-event",
            payload: { event: "fixture-adapter", message: "<script>inert</script>" },
          } as unknown as CloudConsoleErrorReportDetail),
      )
    if (action === "detail") {
      const found = values.find((value) => value.id === id)
      await fulfill(route, found ?? { error: "not_found" }, found ? 200 : 404)
      return
    }
    values = values.filter(
      (value) =>
        (!query.from || value.timestamp >= query.from) &&
        (!query.to || value.timestamp < query.to) &&
        (!query.context || value.context === query.context) &&
        (!query.platform || value.platform === query.platform) &&
        (!query.appVersion || value.appVersion === query.appVersion) &&
        (!query.reportId || value.id === query.reportId) &&
        (!query.search ||
          `${value.title}\n${value.message}`.toLowerCase().includes(query.search.toLowerCase())),
    )
    const asOf =
      query.asOf ??
      options.asOf ??
      `2026-09-11T11:00:${String(sequence++ % 60).padStart(2, "0")}.000000Z`
    const metadata = {
      asOf,
      fetchedAt: "2026-09-11T11:01:00.000000Z",
      status: options.partial ? "partial" : "complete",
      ...(options.partial ? { warnings: ["One partition could not be read."] } : {}),
    }
    if (action === "summary") {
      const counts = new Map<string | null, number>()
      for (const value of values) counts.set(value.context, (counts.get(value.context) ?? 0) + 1)
      const days = new Map<string, number>()
      for (const value of values)
        days.set(value.timestamp.slice(0, 10), (days.get(value.timestamp.slice(0, 10)) ?? 0) + 1)
      await fulfill(route, {
        ...metadata,
        environment,
        sourceId,
        submissions: String(values.length),
        daily: [...days.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([date, count]) => ({ date, submissions: String(count) })),
        contexts: [...counts.entries()].map(([context, count]) => ({
          context,
          submissions: String(count),
        })),
      })
      return
    }
    const offset = query.cursor ? Number(query.cursor.split(":").at(-1)) : 0
    if (query.cursor && !query.cursor.startsWith(`${environment}:${sourceId}:`)) {
      await fulfill(route, { error: "invalid_cursor" }, 400)
      return
    }
    const items = values
      .slice(offset, offset + 50)
      .map(({ detail: _detail, metadata: _metadata, ...value }) => value)
    await fulfill(route, {
      ...metadata,
      items,
      nextCursor:
        offset + 50 < values.length ? `${environment}:${sourceId}:${offset + 50}` : undefined,
    })
  })
  await context.route("**/auth/logout", async (route) => route.fulfill({ status: 204 }))
  return { calls, environments, rows }
}
