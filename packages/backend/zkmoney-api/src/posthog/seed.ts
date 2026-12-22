import { DASHBOARDS, SEED_TAG, type DashboardSpec } from "./seedSpec.js"

export interface SeedTarget {
  host: string
  projectId: string
  apiKey: string
  fetchFn?: typeof fetch
}

export interface SeedOptions {
  dry?: boolean
  prune?: boolean
  reset?: ResetPlan
  onDeleted?: (type: "dashboard" | "insight", name: string) => void
  dashboards?: DashboardSpec[]
}

export type SeedActionKind =
  | "delete"
  | "create"
  | "update"
  | "rename"
  | "unchanged"
  | "conflict"
  | "orphan"
  | "prune"

export interface SeedAction {
  kind: SeedActionKind
  type: "dashboard" | "insight"
  name: string
  from?: string
}

export interface ResetPlan {
  dashboards: { id: number; name: string }[]
  insights: { id: number; name: string }[]
}

export interface SeedSummary {
  actions: SeedAction[]
  dry: boolean
  dashboardUrls: { name: string; url: string }[]
}

interface RemoteDashboard {
  id: number
  name: string | null
  description?: string | null
  tags?: string[]
  deleted?: boolean
}

interface RemoteInsight {
  id: number
  name: string | null
  description?: string | null
  query?: unknown
  dashboards?: number[]
  tags?: string[]
  deleted?: boolean
}

async function request<T>(
  target: SeedTarget,
  method: "GET" | "POST" | "PATCH",
  url: string,
  body?: unknown,
): Promise<T> {
  const fetchFn = target.fetchFn ?? fetch
  const res = await fetchFn(url, {
    method,
    headers: {
      "authorization": `Bearer ${target.apiKey}`,
      "content-type": "application/json",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  if (!res.ok) {
    const detail = (await res.text().catch(() => "")).slice(0, 300)
    throw new Error(`PostHog ${method} ${url} -> ${res.status}: ${detail}`)
  }
  return (await res.json()) as T
}

function apiRoot(target: SeedTarget): string {
  return `${target.host.replace(/\/$/, "")}/api/projects/${target.projectId}`
}

async function listAll<T>(target: SeedTarget, resource: string): Promise<T[]> {
  const out: T[] = []
  let url: string | null = `${apiRoot(target)}/${resource}/?limit=100`
  while (url) {
    const page: { results: T[]; next: string | null } = await request(target, "GET", url)
    out.push(...page.results)
    url = page.next
  }
  return out
}

export function isSubset(spec: unknown, stored: unknown): boolean {
  if (Array.isArray(spec)) {
    return (
      Array.isArray(stored) &&
      spec.length === stored.length &&
      spec.every((item, i) => isSubset(item, stored[i]))
    )
  }
  if (spec && typeof spec === "object") {
    if (!stored || typeof stored !== "object" || Array.isArray(stored)) return false
    return Object.entries(spec).every(([key, value]) =>
      isSubset(value, (stored as Record<string, unknown>)[key]),
    )
  }
  return spec === stored
}

const byName = <T extends { name: string | null; deleted?: boolean }>(
  rows: T[],
): Map<string, T> => {
  const map = new Map<string, T>()
  for (const row of rows) {
    if (row.name && !row.deleted && !map.has(row.name)) map.set(row.name, row)
  }
  return map
}

interface RenamePlan<T> {
  renames: Map<string, { row: T; from: string }>
  conflicts: { row: T; name: string; from: string }[]
}

function planRenames<T extends { id: number; name: string | null; tags?: string[] }>(
  type: "dashboard" | "insight",
  specs: { name: string; formerNames?: string[] }[],
  rows: T[],
  current: Map<string, T>,
): RenamePlan<T> {
  const plan: RenamePlan<T> = { renames: new Map(), conflicts: [] }
  for (const spec of specs) {
    const former = new Set(spec.formerNames)
    const candidates = rows.filter(
      (r) => r.name !== null && former.has(r.name) && (r.tags ?? []).includes(SEED_TAG),
    )
    if (current.has(spec.name)) {
      for (const row of candidates) plan.conflicts.push({ row, name: spec.name, from: row.name! })
    } else if (candidates.length > 1) {
      const found = candidates.map((r) => `#${r.id} "${r.name}"`).join(", ")
      throw new Error(
        `Several seeded ${type}s carry a former name of "${spec.name}" (${found}). ` +
          "Delete or rename the extras in PostHog, then run the seed again.",
      )
    } else if (candidates.length === 1) {
      plan.renames.set(spec.name, { row: candidates[0], from: candidates[0].name! })
    }
  }
  return plan
}

export async function planReset(
  target: SeedTarget,
  spec: DashboardSpec[] = DASHBOARDS,
): Promise<ResetPlan> {
  const specInsightNames = new Set(spec.flatMap((d) => d.insights.map((i) => i.name)))
  const [dashboards, insights] = await Promise.all([
    listAll<RemoteDashboard>(target, "dashboards"),
    listAll<RemoteInsight>(target, "insights"),
  ])
  const label = (row: { id: number; name: string | null }) => ({
    id: row.id,
    name: row.name ?? `#${row.id}`,
  })
  return {
    dashboards: dashboards.filter((d) => !d.deleted).map(label),
    insights: insights
      .filter(
        (i) =>
          !i.deleted && ((i.tags ?? []).includes(SEED_TAG) || specInsightNames.has(i.name ?? "")),
      )
      .map(label),
  }
}

export async function runSeed(target: SeedTarget, options: SeedOptions = {}): Promise<SeedSummary> {
  const spec = options.dashboards ?? DASHBOARDS
  const dry = options.dry === true
  const actions: SeedAction[] = []
  const root = apiRoot(target)

  const specInsightNames = new Set(spec.flatMap((d) => d.insights.map((i) => i.name)))

  const unplanned = <T extends { id: number }>(rows: T[], plan: { id: number }[] = []) => {
    const ids = new Set(plan.map((r) => r.id))
    return rows.filter((r) => !ids.has(r.id))
  }
  const [dashboardRows, insightRows] = await Promise.all([
    listAll<RemoteDashboard>(target, "dashboards"),
    listAll<RemoteInsight>(target, "insights"),
  ])
  const liveDashboards = unplanned(dashboardRows, options.reset?.dashboards).filter(
    (d) => !d.deleted,
  )
  const deletedDashboards = new Set(options.reset?.dashboards.map((d) => d.id))
  const liveInsights = unplanned(insightRows, options.reset?.insights)
    .filter((i) => !i.deleted)
    .map((i) => ({ ...i, dashboards: i.dashboards?.filter((id) => !deletedDashboards.has(id)) }))
  const remoteDashboards = byName(liveDashboards)
  const remoteInsights = byName(liveInsights)
  const dashboardPlan = planRenames("dashboard", spec, liveDashboards, remoteDashboards)
  const insightPlan = planRenames(
    "insight",
    spec.flatMap((d) => d.insights),
    liveInsights,
    remoteInsights,
  )

  if (options.reset) {
    for (const [type, rows] of [
      ["dashboard", options.reset.dashboards],
      ["insight", options.reset.insights],
    ] as const) {
      for (const row of rows) {
        actions.push({ kind: "delete", type, name: row.name })
        if (dry) continue
        await request(target, "PATCH", `${root}/${type}s/${row.id}/`, { deleted: true })
        options.onDeleted?.(type, row.name)
      }
    }
  }

  const dashboardIds = new Map<string, number>()

  for (const dashboard of spec) {
    const renamed = dashboardPlan.renames.get(dashboard.name)
    const existing = renamed?.row ?? remoteDashboards.get(dashboard.name)
    if (!existing) {
      actions.push({ kind: "create", type: "dashboard", name: dashboard.name })
      if (!dry) {
        const created = await request<RemoteDashboard>(target, "POST", `${root}/dashboards/`, {
          name: dashboard.name,
          description: dashboard.description,
          tags: [SEED_TAG],
        })
        dashboardIds.set(dashboard.name, created.id)
      }
      continue
    }
    dashboardIds.set(dashboard.name, existing.id)
    const tags = existing.tags ?? []
    if (!renamed && existing.description === dashboard.description && tags.includes(SEED_TAG)) {
      actions.push({ kind: "unchanged", type: "dashboard", name: dashboard.name })
    } else {
      actions.push(
        renamed
          ? { kind: "rename", type: "dashboard", name: dashboard.name, from: renamed.from }
          : { kind: "update", type: "dashboard", name: dashboard.name },
      )
      if (!dry) {
        await request(target, "PATCH", `${root}/dashboards/${existing.id}/`, {
          ...(renamed ? { name: dashboard.name } : {}),
          description: dashboard.description,
          tags: tags.includes(SEED_TAG) ? tags : [...tags, SEED_TAG],
        })
      }
    }
  }

  for (const dashboard of spec) {
    const dashboardId = dashboardIds.get(dashboard.name)
    for (const insight of dashboard.insights) {
      const renamed = insightPlan.renames.get(insight.name)
      const existing = renamed?.row ?? remoteInsights.get(insight.name)
      if (!existing) {
        actions.push({ kind: "create", type: "insight", name: insight.name })
        if (!dry) {
          await request(target, "POST", `${root}/insights/`, {
            name: insight.name,
            description: insight.description,
            query: insight.query,
            tags: [SEED_TAG],
            dashboards: [dashboardId],
          })
        }
        continue
      }
      const tags = existing.tags ?? []
      const placements = existing.dashboards ?? []
      const placed = dashboardId === undefined || placements.includes(dashboardId)
      const current =
        !renamed &&
        isSubset(insight.query, existing.query) &&
        existing.description === insight.description &&
        tags.includes(SEED_TAG) &&
        placed
      if (current) {
        actions.push({ kind: "unchanged", type: "insight", name: insight.name })
        continue
      }
      actions.push(
        renamed
          ? { kind: "rename", type: "insight", name: insight.name, from: renamed.from }
          : { kind: "update", type: "insight", name: insight.name },
      )
      if (!dry) {
        await request(target, "PATCH", `${root}/insights/${existing.id}/`, {
          ...(renamed ? { name: insight.name } : {}),
          description: insight.description,
          query: insight.query,
          tags: tags.includes(SEED_TAG) ? tags : [...tags, SEED_TAG],
          dashboards: placed ? placements : [...placements, dashboardId],
        })
      }
    }
  }

  for (const [type, plan] of [
    ["dashboard", dashboardPlan],
    ["insight", insightPlan],
  ] as const) {
    for (const { name, from } of plan.conflicts)
      actions.push({ kind: "conflict", type, name, from })
  }

  const migrated = new Set(
    [...insightPlan.renames.values(), ...insightPlan.conflicts].map(({ row }) => row.id),
  )
  for (const [name, insight] of remoteInsights) {
    if (specInsightNames.has(name) || migrated.has(insight.id)) continue
    if (!(insight.tags ?? []).includes(SEED_TAG)) continue
    if (options.prune && !options.reset) {
      actions.push({ kind: "prune", type: "insight", name })
      if (!dry) await request(target, "PATCH", `${root}/insights/${insight.id}/`, { deleted: true })
    } else {
      actions.push({ kind: "orphan", type: "insight", name })
    }
  }

  return {
    actions,
    dry,
    dashboardUrls: [...dashboardIds].map(([name, id]) => ({
      name,
      url: `${target.host.replace(/\/$/, "")}/project/${target.projectId}/dashboard/${id}`,
    })),
  }
}
