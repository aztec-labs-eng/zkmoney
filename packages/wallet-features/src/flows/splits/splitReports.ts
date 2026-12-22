import { splitShareRequestId, type Page } from "@obsidion/front-core/headless"
import { sendReport, type RequestReport } from "../requests/requestReports"

export interface ShareReport {
  seed: Uint8Array
  share: number
  requesterTag: string
  networkId: string
}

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
