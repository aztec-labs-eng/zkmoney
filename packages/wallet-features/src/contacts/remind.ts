/** Where a request's reminder stands on its row. */
export type RemindState = "idle" | "sending" | "sent" | "failed"

/**
 * A request's reminder: sending while its send is in flight, sent within the hold `recent` reads,
 * then failed after a send that failed.
 */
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
