import type { PlatformTelemetry } from "@obsidion/front-core/headless"

/** Where a payer opened a request. `pay_page` is a payee's standing `/pay/<tag>` page. */
export type RequestSource = "contact" | "link" | "pay_page"

// eslint-disable-next-line no-restricted-syntax -- ZKM-1778
const opened = new Set<string>()

/**
 * `request_opened`, once per request per page load: switching between the send sheet and the
 * Ethereum route remounts both. A pay page draws a new id on each mount, so its tag is the key.
 */
export function fireRequestOpened(
  telemetry: Pick<PlatformTelemetry, "event">,
  source: RequestSource,
  id: string,
  amountBucket: string,
  tag?: string,
) {
  const key = source === "pay_page" ? `pay_page:${tag}` : id
  if (opened.has(key)) return
  opened.add(key)
  telemetry.event("request_opened", { source, amount_bucket: amountBucket })
}
