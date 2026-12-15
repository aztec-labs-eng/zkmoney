/**
 * What a payer with no account tells a request's requester, over a messaging client under a fresh
 * key nobody keeps. A payment made another way reads paid on a plain request as soon as its
 * requester's wallet hears it, and on a split share it waits for the requester to confirm it. Only a
 * claimed deposit pays a request at its address.
 */
import { WalletError } from "@obsidion/core/errors"
import { RequestBroadcaster, type BroadcastStatus, type Page } from "@obsidion/front-core/headless"
import { resolveXmtpAddress } from "../contacts/requestActions"

/** Which request a report is about, and the wire network id the requester's wallet compares. */
export interface RequestReport {
  requestId: string
  requesterTag: string
  networkId: string
}

/** Sends one report to `requesterTag`'s wallet; throws when it can't reach it. */
export async function sendReport(
  page: Page,
  requesterTag: string,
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
      throw new WalletError(status.failure.code, status.failure.detail)
  } finally {
    await client.close()
  }
}

/** Tells the requester the payer paid `report.requestId` with their pay method `method`. */
export function reportPaidAnotherWay(
  page: Page,
  { requestId, requesterTag, networkId }: RequestReport,
  method: number,
): Promise<void> {
  return sendReport(page, requesterTag, (broadcaster, recipient) =>
    broadcaster.signalPaidAnotherWay({
      recipientXmtpAddress: recipient,
      requestId,
      networkId,
      method,
    }),
  )
}

/** How long a payer waits after saying they paid before they can say it again. */
export const REMIND_AFTER_MS = 60 * 60_000

/** Whether a payer who last said they paid at `at` can remind the requester at `now`. */
export const remindable = (at: number, now: number): boolean => now - at >= REMIND_AFTER_MS
