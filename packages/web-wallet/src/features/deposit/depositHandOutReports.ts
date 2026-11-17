import type { HandOutReports } from "@obsidion/front-core"
import { showReportableError } from "../../errors/errorModal"
import { failureCode, fireEvent, lapTimer } from "../../lib/analytics"
import { RegistrationPendingError } from "../registration/registrationRail"

/**
 * The deposit screen's hand-out as analytics events. A failed derivation opens the error modal with
 * `friendlyError`'s words, and a publish that waits for the registration reports as deferred.
 */
export const depositHandOutReports = (friendlyError: (e: unknown) => string): HandOutReports => ({
  lap: lapTimer,
  resolveStarted: () => fireEvent("address_resolve_started", { fresh: false }),
  resolveSucceeded: (durationMs, cached) =>
    fireEvent("address_resolve_succeeded", { duration_ms: durationMs, cached, fresh: false }),
  resolveFailed: (e, durationMs) => {
    fireEvent("address_resolve_failed", { duration_ms: durationMs, code: failureCode(e) })
    showReportableError(e, "deposit:resolve", { message: friendlyError(e) })
  },
  stage: (stage, prevStageMs) =>
    fireEvent("deposit_resolve_stage", { stage, prev_stage_ms: prevStageMs }),
  published: (durationMs) => fireEvent("address_published", { duration_ms: durationMs }),
  publishFailed: (e, durationMs) =>
    e instanceof RegistrationPendingError
      ? fireEvent("address_publish_deferred", { reason: e.state.pending })
      : fireEvent("address_publish_failed", { duration_ms: durationMs, code: failureCode(e) }),
})
