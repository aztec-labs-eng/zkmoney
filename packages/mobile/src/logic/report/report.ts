import type { EngineFailure, EngineReply, EngineRequests } from "@obsidion/mobile-engine/protocol"

/** Where a failure's report stands: not sent, on its way, taken by zk.money's reports, or not. */
export type ReportStatus = "ready" | "sending" | "sent" | "unsent"

/**
 * The failures the person reported, as the web wallet's Report button sends one. A failure goes
 * once, by its `report` id, whichever screen shows it: a payment's failure shows on its sheet, then
 * on the payment notice.
 */
export interface Reports {
  /** Where the report of the failure whose `report` is `id` stands. */
  status(id: string): ReportStatus
  subscribe(listener: () => void): () => void
  /**
   * Sends `failure`'s report under `title`, the words the app showed for it. Does nothing for a
   * failure with no `report`, or one already sent, whatever came of it.
   */
  send(failure: EngineFailure, title: string): Promise<void>
}

export function createReports(
  sendReport: (
    params: EngineRequests["sendReport"]["params"],
  ) => Promise<EngineReply<"sendReport">>,
): Reports {
  const statuses = new Map<string, ReportStatus>()
  const listeners = new Set<() => void>()
  const set = (id: string, status: ReportStatus) => {
    statuses.set(id, status)
    for (const listener of listeners) listener()
  }
  return {
    status: (id) => statuses.get(id) ?? "ready",
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    async send({ report }, title) {
      if (!report || statuses.has(report)) return
      set(report, "sending")
      const reply = await sendReport({ failure: report, title })
      set(report, reply.ok && reply.value ? "sent" : "unsent")
    },
  }
}
