// Client-asserted reward actions. Fire-and-forget: the reward is a queue boost, never something
// the UI flow should block or fail on. Push is not here: its reward is awarded server-side when
// the subscription upload lands.

export type ClientAssertedAction = "share-tag-on-x"

export function postRewardAction(action: ClientAssertedAction): void {
  void fetch(`/api/actions/${action}`, { method: "POST" }).catch(() => {})
}

export type QueuePositionResult =
  | { kind: "position"; position: number }
  /** Signed out: the backend answered, there is just no user to rank yet. */
  | { kind: "anonymous" }
  /** Backend unreachable or answering without a position. */
  | { kind: "unavailable" }

/** The signed-in user's real queue position from /api/rewards. */
export async function fetchQueuePosition(): Promise<QueuePositionResult> {
  try {
    const res = await fetch("/api/rewards", { headers: { accept: "application/json" } })
    if (res.status === 401) return { kind: "anonymous" }
    if (!res.ok) return { kind: "unavailable" }
    const { queuePosition } = (await res.json()) as { queuePosition?: number | null }
    return typeof queuePosition === "number"
      ? { kind: "position", position: queuePosition }
      : { kind: "unavailable" }
  } catch {
    return { kind: "unavailable" }
  }
}
