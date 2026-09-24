/**
 * Live notification row for a send, a paylink claim, or a paylink create. The modal hands off once
 * the passkey ceremony ends, so the proof runs with no UI attached to it — this row is where the
 * user watches the rest, and where a failure surfaces if they have already navigated away.
 *
 * Deposits and withdrawals need none of this: both have a stored record, and
 * `BridgeNotificationProducer` mints their live row off the record's phase.
 */
import { AppNotificationStore, type CreateAppNotificationInput } from "@obsidion/front-core"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import type { PayStage } from "../contacts/contactPay"
import type { ClaimStage } from "../paylink/ClaimLinkModal"
import type { CreateStage } from "../paylink/types"

// Kept short: the row ellipsizes past roughly thirty characters including the summary.
const SEND_STAGE_TEXT: Record<PayStage, string> = {
  resolving: "Preparing",
  proving: "Proving privately",
  submitting: "Submitting",
}

const CREATE_STAGE_TEXT: Record<CreateStage, string> = {
  building: "Preparing",
  proving: "Proving privately",
  submitting: "Submitting",
}

const CLAIM_STAGE_TEXT: Record<ClaimStage, string> = {
  "signing-in": "Signing in with Google",
  "proving-jwt": "Proving your email",
  "building": "Preparing",
  "proving": "Proving privately",
  "submitting": "Submitting",
}

export interface TxProgressNotification<Stage extends string> {
  stage: (stage: Stage) => void
  done: (txHash: string) => void
  fail: (message: string) => void
  /** Submitted, outcome not yet known: keep the row pending rather than failing it. */
  inFlight: (txHash: string) => void
  /** Nothing was sent: hide the row instead of failing it. */
  cancel: () => void
}

interface RowCopy<Stage extends string> {
  producer: string
  stageText: Record<Stage, string>
  live: string
  settled: string
  failed: string
  /** Shown once it is on its way and the wallet stopped watching. */
  unsettled: string
  icon: string
}

const SEND: RowCopy<PayStage> = {
  producer: "send",
  stageText: SEND_STAGE_TEXT,
  live: "Sending",
  settled: "Sent",
  failed: "Send failed",
  unsettled: "Still confirming",
  icon: "arrow.up.right",
}

const CREATE: RowCopy<CreateStage> = {
  producer: "paylink-create",
  stageText: CREATE_STAGE_TEXT,
  live: "Creating paylink",
  settled: "Paylink created",
  failed: "Paylink failed",
  unsettled: "Still confirming",
  icon: "link",
}

const CLAIM: RowCopy<ClaimStage> = {
  producer: "paylink-claim",
  stageText: CLAIM_STAGE_TEXT,
  live: "Receiving",
  settled: "Received",
  failed: "Claim failed",
  unsettled: "Still confirming",
  icon: "arrow.down.left",
}

function track<Stage extends string>(
  copy: RowCopy<Stage>,
  summary: string,
): TxProgressNotification<Stage> {
  const store = AppNotificationStore.get(webStorage)
  const id = `${copy.producer}:${crypto.randomUUID()}`
  const timestampMs = Date.now()
  const write = (
    patch: Omit<
      CreateAppNotificationInput,
      "id" | "sourceId" | "timestampMs" | "producer" | "domain"
    >,
  ) =>
    void store
      .upsert({
        id,
        sourceId: id,
        timestampMs,
        producer: copy.producer,
        domain: "transaction",
        ...patch,
      })
      .catch(console.warn)

  return {
    stage: (stage) =>
      write({
        title: copy.live,
        description: `${summary} · ${copy.stageText[stage]}`,
        systemIcon: copy.icon,
        severity: "info",
        pending: true,
        target: { type: "transfer.pending" },
      }),
    done: (txHash) =>
      write({
        title: copy.settled,
        description: summary,
        systemIcon: "checkmark.circle.fill",
        severity: "success",
        target: { type: "transfer.txDetail", txHash },
      }),
    fail: (message) =>
      write({
        title: copy.failed,
        description: message,
        systemIcon: "exclamationmark.triangle.fill",
        severity: "error",
        target: { type: "transfer.pending" },
      }),
    // Not a live row: nothing in this tab advances it. The transaction's own row settles on chain.
    inFlight: (txHash) =>
      write({
        title: copy.unsettled,
        description: `${summary} · sent, waiting for the network`,
        systemIcon: "clock.arrow.circlepath",
        severity: "info",
        target: { type: "transfer.txDetail", txHash },
      }),
    cancel: () => void store.dismiss(id).catch(console.warn),
  }
}

/** `summary` is the row's second line once sent — e.g. "$25 to @alice". */
export function trackSendProgress(summary: string): TxProgressNotification<PayStage> {
  return track(SEND, summary)
}

/** `summary` is the row's second line once received — e.g. "$25 via paylink". */
export function trackClaimProgress(summary: string): TxProgressNotification<ClaimStage> {
  return track(CLAIM, summary)
}

/** `summary` is the row's second line once created — e.g. "$25 paylink". */
export function trackCreateProgress(summary: string): TxProgressNotification<CreateStage> {
  return track(CREATE, summary)
}
