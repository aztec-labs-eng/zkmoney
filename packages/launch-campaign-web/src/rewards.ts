// Client-asserted reward actions. Fire-and-forget: the reward is a queue boost, never something
// the UI flow should block or fail on.

export type ClientAssertedAction = "share-tag-on-x" | "enable-push-notifications"

export function postRewardAction(action: ClientAssertedAction): void {
  void fetch(`/api/actions/${action}`, { method: "POST" }).catch(() => {})
}
