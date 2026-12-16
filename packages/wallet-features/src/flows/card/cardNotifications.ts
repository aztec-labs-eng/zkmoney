/**
 * The card's events for the bell. A Task reads the Card System's events of the last day and records
 * each under its own id, so reading one again changes nothing. It runs once the card tab has opened
 * the card in this page: until then the wallet does not call the Card System.
 */
import {
  task,
  type Notifications,
  type ReadonlyStore,
  type Task,
} from "@obsidion/front-core/headless"
import type { CardPart } from "./cardPart"

const POLL_MS = 60_000
const DAY_SECONDS = 24 * 60 * 60

export function cardNotifications({
  card,
  opened,
  notifications,
  now,
}: {
  /** The card part, once the tab opened it. */
  card: () => CardPart | undefined
  opened: ReadonlyStore<boolean>
  notifications: Pick<Notifications, "record">
  now: () => number
}): Task {
  return task("cardNotifications", {
    needs: {},
    when: opened,
    every: POLL_MS,
    run: async () => {
      const part = card()
      if (part?.session.auth.get().status !== "ready") return
      const since = Math.floor(now() / 1000) - DAY_SECONDS
      for (const notice of await part.session.api().notifications(since)) {
        await notifications.record({
          id: `card:${notice.id}`,
          at: notice.at * 1000,
          kind: "cardEvent",
          data: { event: notice.kind, cardId: notice.cardId, args: { ...notice.data } },
        })
      }
    },
  })
}
