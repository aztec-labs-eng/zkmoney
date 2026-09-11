import { useCallback, useEffect, useState } from "react"
import type {
  CloudConsoleFilter,
  CloudConsoleQuery,
  CloudConsoleSourceDescriptor,
} from "@obsidion/core/types"

export const publicFilters = [
  "from",
  "to",
  "platform",
  "appVersion",
  "context",
  "reportId",
] as const
export type Filters = Partial<Record<CloudConsoleFilter, string>>
export type Route = {
  environment?: string
  sourceId?: string
  reportId?: string
  filters: Filters
  invalid?: boolean
}

export function readRoute(): Route {
  const url = new URL(location.href)
  const filters: Filters = {}
  for (const key of publicFilters) {
    const value = url.searchParams.get(key)
    if (value) filters[key] = value
  }
  if (url.pathname === "/") return { filters }
  const match = /^\/environments\/([^/]+)(?:\/reports\/([^/]+)(?:\/([^/]+))?)?\/?$/.exec(
    url.pathname,
  )
  if (!match) return { filters, invalid: true }
  try {
    return {
      environment: decodeURIComponent(match[1]),
      sourceId: match[2] && decodeURIComponent(match[2]),
      reportId: match[3] && decodeURIComponent(match[3]),
      filters,
    }
  } catch {
    return { filters, invalid: true }
  }
}

export function routeUrl(route: Route) {
  let path = route.environment ? `/environments/${encodeURIComponent(route.environment)}` : "/"
  if (route.environment && route.sourceId) path += `/reports/${encodeURIComponent(route.sourceId)}`
  if (route.environment && route.sourceId && route.reportId)
    path += `/${encodeURIComponent(route.reportId)}`
  const params = new URLSearchParams()
  for (const key of publicFilters) if (route.filters[key]) params.set(key, route.filters[key]!)
  return path + (params.size ? `?${params}` : "")
}

export function useRoute() {
  const [route, setRoute] = useState(readRoute)
  useEffect(() => {
    const change = () => setRoute(readRoute())
    window.addEventListener("popstate", change)
    return () => window.removeEventListener("popstate", change)
  }, [])
  const navigate = useCallback((next: Route, replace = false) => {
    history[replace ? "replaceState" : "pushState"](null, "", routeUrl(next))
    setRoute(next)
  }, [])
  return [route, navigate] as const
}

export function supportedFilters(filters: Filters, source: CloudConsoleSourceDescriptor): Filters {
  return Object.fromEntries(
    Object.entries(filters).filter(
      ([key, value]) =>
        value &&
        source.filters.includes(key as CloudConsoleFilter) &&
        (key !== "search" || source.capabilities.search),
    ),
  )
}

export function toQuery(filters: Filters): CloudConsoleQuery {
  return { ...filters, limit: 50 }
}
