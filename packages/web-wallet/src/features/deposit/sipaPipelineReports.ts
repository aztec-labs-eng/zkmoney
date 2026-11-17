import type { SipaPipelineReports } from "@obsidion/front-core"
import { fireEvent } from "../../lib/analytics"

/** The SIPA pipeline's claim runs as analytics events. */
export const sipaPipelineReports: SipaPipelineReports = {
  syncFailed: () =>
    fireEvent("action_failed", { action: "deposit:sync", code: "note_sync_failed" }),
  swept: (durationMs, registration) =>
    fireEvent("deposit_swept", {
      duration_ms: durationMs,
      ...(registration && { registration: true }),
    }),
}
