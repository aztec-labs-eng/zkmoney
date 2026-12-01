/**
 * What a payer on a split's link tells its requester, over a messaging client under a fresh key
 * nobody keeps: that they paid their share another way, or which deposit address they were shown
 * for it. Neither claims anything by itself: the requester confirms a payment made another way, and
 * only a claimed deposit at the address pays the share.
 */
import { WalletError } from "@obsidion/core/errors"
import {
  RequestBroadcaster,
  splitShareRequestId,
  type BroadcastStatus,
  type Page,
} from "@obsidion/front-core/headless"
import { resolveXmtpAddress } from "../contacts/requestActions"

/** Whose share a report is about: the split's seed, the share's place and the requester's tag. */
export interface ShareReport {
  seed: Uint8Array
  share: number
  requesterTag: string
  /** The wire network id the requester's wallet compares. */
  networkId: string
}

async function report(
  page: Page,
  { requesterTag }: ShareReport,
  send: (broadcaster: RequestBroadcaster, recipient: string) => Promise<BroadcastStatus>,
): Promise<void> {
  const open = page.platform.throwawayMessenger
  if (!open) throw new WalletError("messaging.unsupported", "this front sends no reports")
  const recipient = await resolveXmtpAddress({ page }, requesterTag)
  if (!recipient) throw new WalletError("contact.cannotReceive", requesterTag)
  const client = await open()
  try {
    const status = await send(new RequestBroadcaster(client), recipient)
    if (status.status === "skipped") throw new WalletError("contact.cannotReceive", status.reason)
    if (status.status === "failed")
      throw new WalletError("request.undelivered", status.reason, {
        data: { reason: status.reason },
      })
  } finally {
    await client.close()
  }
}

/** Tells the requester the payer paid share `report.share` with their pay method `method`. */
export function reportPaidAnotherWay(
  page: Page,
  share: ShareReport,
  method: number,
): Promise<void> {
  return report(page, share, (broadcaster, recipient) =>
    broadcaster.signalPaidAnotherWay({
      recipientXmtpAddress: recipient,
      requestId: splitShareRequestId(share.seed, share.share),
      networkId: share.networkId,
      method,
    }),
  )
}

/** Tells the requester a deposit at `sipaAddress` pays share `report.share`. */
export function reportDepositAddress(
  page: Page,
  share: ShareReport,
  sipaAddress: string,
): Promise<void> {
  return report(page, share, (broadcaster, recipient) =>
    broadcaster.signalDepositAddress({
      recipientXmtpAddress: recipient,
      requestId: splitShareRequestId(share.seed, share.share),
      networkId: share.networkId,
      sipaAddress,
    }),
  )
}
