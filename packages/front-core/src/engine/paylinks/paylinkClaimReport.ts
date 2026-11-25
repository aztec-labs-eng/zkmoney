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

/**
 * The `claimed` lifecycle event of a claim to Ethereum. The burn can outlive the screen that started
 * it (a broadcast recovered after an error, a closed tab), so the event is saved as the burn starts
 * and sent once its withdrawal record shows the burn mined on L2, by whichever surface sees that
 * first. Keyed by the record's `paylinkId`; only the link hash, flavor and amount range are kept, and
 * only while analytics is on. The write that drops a claim decides it is sent, so this browser
 * sends a claim at most once; delivery is the usual unacknowledged POST.
 */

/** What a claim's report reads of its page: the clock, and the front's telemetry. */
export type ClaimReportPage = Pick<Page, "now"> & {
  platform: { telemetry: Pick<PlatformTelemetry, "analyticsEnabled" | "paylinkEvent"> }
}

/** Past the burn: the escrow is spent on L2, whatever the L1 leg does next. */
const mined = (r: WithdrawalRecord) => r.phase !== "submitting" && r.phase !== "failed"

/** Saves the claim this burn will make. Call before the burn is signed; never throws. */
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
  // Analytics must never hold up a claim.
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

/** Sends every saved claim whose burn has mined, and forgets it. Never throws. */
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
      // Saved by `owePaylinkClaim` from these types.
      flavor: claim.flavor as PaylinkFlavor,
      amount_bucket: claim.amount_bucket as PaylinkAmountBucket,
      paylink_ph: claim.paylink_ph,
    })
}
