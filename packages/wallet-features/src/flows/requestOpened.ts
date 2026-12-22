import type { PlatformTelemetry } from "@obsidion/front-core/headless"

export type RequestSource = "contact" | "link" | "pay_page"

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
