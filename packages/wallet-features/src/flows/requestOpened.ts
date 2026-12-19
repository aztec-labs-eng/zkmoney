import type { PlatformTelemetry } from "@obsidion/front-core/headless"

/** Where a payer opened a request. `pay_page` is a payee's standing `/pay/<tag>` page. */
export type RequestSource = "contact" | "link" | "pay_page"

/**
 * `request_opened`, once per request per page load: switching between the send sheet and the
 * Ethereum route remounts both. A pay page draws a new id on each mount, so its tag is the key.
 * `split` marks a split bill's share.
 */
export function fireRequestOpened(
  telemetry: Pick<PlatformTelemetry, "event" | "firstInPage">,
  source: RequestSource,
  id: string,
  amountBucket: string,
  { tag, split }: { tag?: string; split?: boolean } = {},
) {
  const key = source === "pay_page" ? `pay_page:${tag}` : id
  if (!telemetry.firstInPage(`request_opened:${key}`)) return
  telemetry.event("request_opened", {
    source,
    amount_bucket: amountBucket,
    ...(split && { split: true }),
  })
}

/** `request_paid`, once the send that pays a request has its transaction's hash. */
export function fireRequestPaid(
  telemetry: Pick<PlatformTelemetry, "event">,
  source: RequestSource,
  amountBucket: string,
) {
  telemetry.event("request_paid", { source, amount_bucket: amountBucket })
}
