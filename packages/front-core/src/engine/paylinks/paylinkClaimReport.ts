import type { WithdrawalRecord } from "../../core/services/bridge/types"
import { bestEffort } from "../errors"
import type { Page, PlatformTelemetry } from "../page/page"
import type { OwedClaims } from "../transfers/owedClaims"
import {
  paylinkAmountBucket,
  paylinkPh,
  type PaylinkAmountBucket,
  type PaylinkFlavor,
} from "./paylinkAnalytics"

export type ClaimReportPage = Pick<Page, "now"> & {
  platform: { telemetry: Pick<PlatformTelemetry, "analyticsEnabled" | "paylinkEvent"> }
}

const mined = (r: WithdrawalRecord) => r.phase !== "submitting" && r.phase !== "failed"

export async function owePaylinkClaim(
  page: ClaimReportPage,
  claims: OwedClaims,
  paylinkId: string,
  claim: {
    rollupAddress: string
    secret: { toBuffer(): Uint8Array }
    flavor: PaylinkFlavor
    amount: bigint
    decimals: number
  },
): Promise<void> {
  if (!page.platform.telemetry.analyticsEnabled()) return
  await bestEffort(
    "unknown",
    paylinkPh({ rollupAddress: claim.rollupAddress, secret: claim.secret }).then((ph) =>
      claims.owe({
        paylinkId,
        paylink_ph: ph,
        flavor: claim.flavor,
        amount_bucket: paylinkAmountBucket(claim.amount, claim.decimals),
        at: page.now(),
      }),
    ),
  )
}

export async function reportPaylinkClaims(
  page: ClaimReportPage,
  records: readonly WithdrawalRecord[],
  claims: OwedClaims,
): Promise<void> {
  const isMined = (id: string) =>
    records.some((r) => r.paylinkId === id && r.intent !== "registration" && mined(r))
  const sent = await bestEffort("unknown", claims.settle(isMined, page.now()))
  for (const claim of sent ?? [])
    page.platform.telemetry.paylinkEvent({
      stage: "claimed",
      flavor: claim.flavor as PaylinkFlavor,
      amount_bucket: claim.amount_bucket as PaylinkAmountBucket,
      paylink_ph: claim.paylink_ph,
    })
}
