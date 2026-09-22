// The expiry-reminder sweep's invocation seam: EventBridge Scheduler invokes the API function with
// this event every few minutes (iac/launch-campaign/reminders.tf), and `pnpm reminders:send` runs
// the same sweep locally. The domain logic lives in reminders.ts; this only binds it to a
// ServerContext.

import type { ServerContext } from "./auth"
import { sendDueExpiryReminders, type ReminderSweepSummary } from "./reminders"

const TASK_KIND = "lcw.send-expiry-reminders"

export interface ReminderSweepInvokeEvent {
  lcwTask: typeof TASK_KIND
}

export const REMINDER_SWEEP_EVENT: ReminderSweepInvokeEvent = { lcwTask: TASK_KIND }

/** Distinguishes the scheduler's invocations from API Gateway events in the Lambda entry. */
export function isReminderSweepInvoke(event: unknown): event is ReminderSweepInvokeEvent {
  return (
    typeof event === "object" &&
    event !== null &&
    (event as { lcwTask?: unknown }).lcwTask === TASK_KIND
  )
}

export async function runReminderSweep(context: ServerContext): Promise<ReminderSweepSummary> {
  const { db, campaign } = context
  const summary = await sendDueExpiryReminders(db, {
    mailer: campaign.reminderMailer,
    events: campaign.serverEvents,
    siteUrl: campaign.siteUrl,
  })
  if (summary.sent > 0 || summary.failed > 0) {
    console.log(`[reminders] expiry sweep: sent ${summary.sent}, failed ${summary.failed}`)
  }
  return summary
}
