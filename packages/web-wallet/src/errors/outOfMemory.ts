export const OUT_OF_MEMORY = {
  title: "Not enough memory",
  message:
    "The browser could not give zk.money the memory it needs. Wait a few seconds, then reload the page.",
  reloadLabel: "Reload page",
}

export function isOutOfMemory(e: unknown): boolean {
  if (e instanceof AggregateError) return e.errors.length > 0 && e.errors.every(isOutOfMemory)
  return e instanceof Error && e.message === "Out of memory"
}
