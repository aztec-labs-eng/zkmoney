import { sitePath } from "../lib/sitePath"
// Client-asserted reward actions. Fire-and-forget: the reward is a queue boost, never something
// the UI flow should block or fail on. Push is not here: its reward is awarded server-side when
// the subscription upload lands.

export type ClientAssertedAction = "share-tag-on-x"

export async function postRewardAction(action: ClientAssertedAction): Promise<void> {
  const res = await fetch(sitePath(`/api/actions/${action}`), { method: "POST" })
  if (!res.ok) throw new Error(`reward action failed: ${res.status}`)
}
