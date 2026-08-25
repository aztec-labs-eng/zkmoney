/**
 * Live notification row for a send. The pay modal hands off once the passkey ceremony ends, so the
 * proof runs with no UI attached to it — this row is where the user watches the rest, and where a
 * failure surfaces if they have already navigated away.
 *
 * Deposits and withdrawals need none of this: both have a stored record, and
 * `BridgeNotificationProducer` mints their live row off the record's phase.
 */
import { AppNotificationStore, type CreateAppNotificationInput } from "@obsidion/front-core"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import type { PayStage } from "../contacts/contactPay"

// Kept short: the row ellipsizes past roughly thirty characters including the summary.
const STAGE_TEXT: Record<PayStage, string> = {
  resolving: "Preparing",
  proving: "Proving privately",
  submitting: "Submitting",
}

export interface SendProgressNotification {
  stage: (stage: PayStage) => void
  done: (txHash: string) => void
  fail: (message: string) => void
}

/** `summary` is the row's second line once sent — e.g. "$25 to @alice". */
export function trackSendProgress(summary: string): SendProgressNotification {
  const store = AppNotificationStore.get(webStorage)
  const id = `send:${crypto.randomUUID()}`
  const timestampMs = Date.now()
  const write = (
    patch: Omit<
      CreateAppNotificationInput,
      "id" | "sourceId" | "timestampMs" | "producer" | "domain"
    >,
  ) =>
    void store
      .upsert({ id, sourceId: id, timestampMs, producer: "send", domain: "transaction", ...patch })
      .catch(console.warn)

  return {
    stage: (stage) =>
      write({
        title: "Sending",
        description: `${summary} · ${STAGE_TEXT[stage]}`,
        systemIcon: "arrow.up.right",
        severity: "info",
        pending: true,
        target: { type: "transfer.pending" },
      }),
    done: (txHash) =>
      write({
        title: "Sent",
        description: summary,
        systemIcon: "checkmark.circle.fill",
        severity: "success",
        target: { type: "transfer.txDetail", txHash },
      }),
    fail: (message) =>
      write({
        title: "Send failed",
        description: message,
        systemIcon: "exclamationmark.triangle.fill",
        severity: "error",
        target: { type: "transfer.pending" },
      }),
  }
}
