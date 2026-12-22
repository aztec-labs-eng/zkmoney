import { WalletError } from "@obsidion/core/errors"
import { RequestBroadcaster, type BroadcastStatus, type Page } from "@obsidion/front-core/headless"
import { resolveXmtpAddress } from "../contacts/requestActions"

export interface RequestReport {
  requestId: string
  requesterTag: string
  networkId: string
}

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

export const REMIND_AFTER_MS = 60 * 60_000

export const remindable = (at: number, now: number): boolean => now - at >= REMIND_AFTER_MS
