export function isOutOfMemory(e: unknown): boolean {
  if (e instanceof AggregateError) return e.errors.length > 0 && e.errors.every(isOutOfMemory)
  return e instanceof Error && e.message === "Out of memory"
}
