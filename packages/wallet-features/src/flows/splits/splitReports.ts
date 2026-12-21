/**
 * What a payer on a split's link tells its requester about the deposit address they were shown for
 * their share, over a messaging client under a fresh key nobody keeps. Only a claimed deposit at the
 * address pays the share.
 */
import { splitShareRequestId, type Page } from "@obsidion/front-core/headless"
import { sendReport, type RequestReport } from "../requests/requestReports"

/** Whose share a report is about: the split's seed, the share's place and the requester's tag. */
export interface ShareReport {
  seed: Uint8Array
  share: number
  requesterTag: string
  /** The wire network id the requester's wallet compares. */
  networkId: string
}

/** The request share `report.share` is paid as, to report on. */
export const shareRequest = ({
  seed,
  share,
  requesterTag,
  networkId,
}: ShareReport): RequestReport => ({
  requestId: splitShareRequestId(seed, share),
  requesterTag,
  networkId,
})

/** Tells the requester a deposit at `sipaAddress` pays share `report.share`. */
export function reportDepositAddress(
  page: Page,
  share: ShareReport,
  sipaAddress: string,
): Promise<void> {
  const { requestId, networkId } = shareRequest(share)
  return sendReport(page, share.requesterTag, (broadcaster, recipient) =>
    broadcaster.signalDepositAddress({
      recipientXmtpAddress: recipient,
      requestId,
      networkId,
      sipaAddress,
    }),
  )
}
