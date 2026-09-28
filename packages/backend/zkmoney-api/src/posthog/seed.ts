/**
 * Idempotent PostHog seeder over the seedSpec dashboards, driven by PostHog's private API (a
 * personal API key — NOT the ingest project key the forwarder uses). Matches server objects by
 * exact name, creates what is missing, PATCHes drift, and reports seeded insights whose name left
 * the spec (--prune soft-deletes those).
 *
 * A spec object's formerNames let a reseed rename a seeded object in place, which keeps its ID,
 * links and placements. The rename happens only when no live object has the current name and
 * exactly one seed-tagged object has a former name. A former-name object next to a current one is
 * reported as a conflict and left alone, even with --prune. Several former-name objects for one
 * spec object stop the run before any write.
 *
 * Drift detection is subset-based: the stored query must contain every key/value the spec sets
 * (the server may add defaults on save without triggering churn), and the insight must carry the
 * seed tag, the spec description, and its dashboard placement. Extra tags and extra dashboard
 * placements added by analysts are preserved on update.
 *
 * --reset soft-deletes a plan from planReset: every dashboard in the project, including ones analysts
 * made, and every insight the seeder owns or would adopt by name. It then seeds from scratch.
 */
import { DASHBOARDS, SEED_TAG, type DashboardSpec } from "./seedSpec.js"

export interface SeedTarget {
  /** Private API host (https://us.posthog.com / https://eu.posthog.com), not the ingest host. */
  host: string
  projectId: string
  /** Personal API key with insight:write + dashboard:write on the project. */
  apiKey: string
  fetchFn?: typeof fetch
}

export interface SeedOptions {
  /** Report the plan without writing. */
  dry?: boolean
  /** Soft-delete seeded insights whose name is no longer in the spec. Ignored with `reset`. */
  prune?: boolean
  /** Soft-delete exactly these objects, then seed from scratch. */
  reset?: ResetPlan
  /** Called after each reset delete lands. */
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
  /** rename and conflict: the former name the object carries on the server. */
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

/** Walk PostHog's paginated list responses to the end. */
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

/** True when every key/value `spec` sets exists identically in `stored` (extra stored keys pass). */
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
  /** Spec name → the one seeded row still under a former name. */
  renames: Map<string, { row: T; from: string }>
  /** Seeded former-name rows left alone because the spec name already exists. */
  conflicts: { row: T; name: string; from: string }[]
}

/**
 * Pairs spec objects with seeded rows under their former names. Untagged rows are never
 * candidates, so an analyst's object that happens to use an old name is not taken over. Throws
 * when several rows are candidates for one spec object; runSeed calls this before any write.
 */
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

/**
 * Lists what --reset deletes. Both lists are read before any write, and runSeed deletes only these
 * rows, so the operator confirms the exact set.
 */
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

  // Both lists are read before any write, so a failed read never leaves a half-reset project. Planned
  // rows are excluded; anything added since planning is matched, not duplicated. Dashboard and
  // insight IDs are separate sequences, so each list is filtered by its own plan.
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
  // Surviving insights drop placements on dashboards the reset deletes; PostHog rejects deleted IDs.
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
            // dashboardId is always set outside --dry: the dashboard was found or just created.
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

  // Seeded insights whose name left the spec. Dashboards are never pruned — only reported by
  // their own orphan action would be ambiguous with analyst-owned ones, so spec removal of a
  // dashboard leaves it in place for a human to delete.
  const migrated = new Set(
    [...insightPlan.renames.values(), ...insightPlan.conflicts].map(({ row }) => row.id),
  )
  for (const [name, insight] of remoteInsights) {
    if (specInsightNames.has(name) || migrated.has(insight.id)) continue
    if (!(insight.tags ?? []).includes(SEED_TAG)) continue
    // A reset deletes only its confirmed plan, which already holds every seeded orphan.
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
