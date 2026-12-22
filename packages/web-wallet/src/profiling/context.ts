import type { Category } from "./types"

export interface SpanContext {
  id: string
  parentId: string | null
  name: string
  category: Category
}

const SPAN_KEY = "profiler:span"

interface SpanZone {
  readonly parent: SpanZone | null
  get(key: typeof SPAN_KEY): SpanContext | undefined
  fork(spec: { name: string; properties: Record<typeof SPAN_KEY, SpanContext> }): SpanZone
  run<T>(fn: () => T): T
}

function getZone(): { current?: SpanZone } | undefined {
  return (globalThis as { Zone?: { current?: SpanZone } }).Zone
}

export function zoneAvailable(): boolean {
  const Zone = getZone()
  return !!Zone && !!Zone.current
}

export function currentSpan(): SpanContext | undefined {
  const Zone = getZone()
  if (!Zone || !Zone.current) return undefined
  return Zone.current.get(SPAN_KEY)
}

export function findAncestorSpan(skipCategories: ReadonlySet<Category>): SpanContext | undefined {
  const Zone = getZone()
  if (!Zone || !Zone.current) return undefined
  let zone: SpanZone | null = Zone.current
  while (zone) {
    const span: SpanContext | undefined = zone.get(SPAN_KEY)
    if (span && !skipCategories.has(span.category)) return span
    zone = zone.parent
  }
  return undefined
}

export function runInSpan<T>(span: SpanContext, fn: () => T): T {
  const Zone = getZone()
  if (!Zone || !Zone.current) return fn()
  const zone = Zone.current.fork({
    name: `${span.category}:${span.name}`,
    properties: { [SPAN_KEY]: span },
  })
  return zone.run(fn)
}

export function bindCurrentZone<F extends (...args: never[]) => unknown>(fn: F): F {
  const Zone = getZone()
  if (!Zone || !Zone.current) return fn
  const captured = Zone.current
  const bound: ((...args: Parameters<F>) => unknown) & { __zoneBound?: true } = (...args) =>
    captured.run(() => fn(...args))
  bound.__zoneBound = true
  return bound as F
}
