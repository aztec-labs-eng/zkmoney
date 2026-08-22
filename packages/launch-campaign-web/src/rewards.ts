// Client-asserted reward actions. Fire-and-forget: the reward is a queue boost, never something
// the UI flow should block or fail on. Push is not here: its reward is awarded server-side when
// the subscription upload lands.

export type ClientAssertedAction = "share-tag-on-x"

export function postRewardAction(action: ClientAssertedAction): void {
  void fetch(`/api/actions/${action}`, { method: "POST" }).catch(() => {})
}

/** The signed-in user's real queue position from /api/admission; null when signed out, the
 * backend is unreachable, or the response has no position. */
export async function fetchQueuePosition(): Promise<number | null> {
  try {
    const res = await fetch("/api/admission", { headers: { accept: "application/json" } })
    if (!res.ok) return null
    const { queuePosition } = (await res.json()) as { queuePosition?: number | null }
    return typeof queuePosition === "number" ? queuePosition : null
  } catch {
    return null
  }
}
