/**
 * The card's entries for the notifications bell (SH-SFR-21), built from the data the card tab loads: an approved
 * or declined purchase, a refund, a lock by the Card System, and an independent withdrawal that is ready to
 * collect. No push: the bell reads them when the wallet is open. Each fact has a stable id, so a reload records
 * it once, and a fact older than the bell's window never rings.
 */
import { NOTIFICATION_WINDOW_MS, type NotificationEvent } from "@obsidion/front-core/headless"
import { exitStage, liveCard, timeline } from "../../card/cardView"
import type { CardOverview } from "./cardOverview"

/** `now` is unix milliseconds. */
export function cardEvents(overview: CardOverview, now: number): NotificationEvent[] {
  const events: NotificationEvent[] = []
  const add = (event: NotificationEvent) => {
    if (event.at >= now - NOTIFICATION_WINDOW_MS) events.push(event)
  }
  for (const card of overview.cards) {
    const rows = timeline(overview.transactions[card.id] ?? [], [])
    for (const row of rows) {
      if (row.status === "refund") {
        add({
          id: `card:refund:${row.id}`,
          at: row.atSeconds * 1000,
          kind: "card",
          data: { what: "refund", cents: row.cents },
        })
      } else if (row.status === "pending" || row.status === "completed") {
        add({
          id: `card:purchase:${row.id}`,
          at: row.atSeconds * 1000,
          kind: "card",
          data: { what: "purchase", cents: Math.abs(row.cents), merchant: row.title },
        })
      }
    }
  }
  for (const row of timeline([], overview.decisions)) {
    add({
      id: `card:declined:${row.id}`,
      at: row.atSeconds * 1000,
      kind: "card",
      data: { what: "declined", cents: Math.abs(row.cents), reason: row.declineCode },
    })
  }
  const live = liveCard(overview)
  if (live?.locked && live.lockReason && live.lockReason !== "user") {
    // The Card System locked it. It has no time of its own, so it rings when first seen.
    add({
      id: `card:locked:${live.id}:${live.lockReason}`,
      at: now,
      kind: "card",
      data: { what: "locked", reason: live.lockReason },
    })
  }
  for (const [address, view] of Object.entries(overview.chain)) {
    const stage = exitStage(view.exit, overview.l2Seconds)
    if (stage.kind === "due") {
      add({
        id: `card:exit:${address}:${view.exit.payoutAt}`,
        at: Number(view.exit.payoutAt) * 1000,
        kind: "card",
        data: { what: "exitReady" },
      })
    }
  }
  return events
}
