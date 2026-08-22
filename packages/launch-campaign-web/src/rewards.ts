// Client-asserted reward actions. Fire-and-forget: the reward is a queue boost, never something
// the UI flow should block or fail on. Push is not here: its reward is awarded server-side when
// the subscription upload lands.

export type ClientAssertedAction = "share-tag-on-x"

export function postRewardAction(action: ClientAssertedAction): void {
  void fetch(`/api/actions/${action}`, { method: "POST" }).catch(() => {})
}
