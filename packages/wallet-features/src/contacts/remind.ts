export type RemindState = "idle" | "sending" | "sent" | "failed"

export function remindState(
  id: string,
  { sending, failed }: { sending: ReadonlySet<string>; failed: ReadonlySet<string> },
  recent: boolean,
): RemindState {
  if (sending.has(id)) return "sending"
  if (recent) return "sent"
  return failed.has(id) ? "failed" : "idle"
}

export function without(set: ReadonlySet<string>, id: string): ReadonlySet<string> {
  if (!set.has(id)) return set
  const next = new Set(set)
  next.delete(id)
  return next
}
