/**
 * RequestDeliveryAdapter — the real delivery seam behind
 * `RequestDelivery.announce` (a no-op stub in `requestStorage.ts` until this
 * reassigns it at bootstrap).
 *
 * Given a locally-stored outgoing `PaymentRequest`, it resolves the contact's
 * XMTP address from their tag and announces the request over XMTP via
 * `RequestBroadcaster`. Link requests (`kind === "link"`) carry no contact and
 * are skipped — they are fulfilled by whoever opens the link, not announced.
 *
 * Never throws: the broadcaster returns a status, and any resolve failure is
 * logged and swallowed (the local row already exists; delivery is best-effort).
 */

import type { RequestBroadcaster } from "@obsidion/front-core"
import { logger as defaultLogger } from "@obsidion/front-core"

import type { PaymentRequest } from "../../utils/requestStorage"

export interface RequestDeliveryDeps {
  broadcaster: RequestBroadcaster
  /** Resolve a contact tag to its published XMTP address, or null when the tag
   *  is unregistered / has no XMTP binding. Throws only on transport failure. */
  resolveXmtpAddress: (tag: string) => Promise<string | null>
  /** Live current-account getter — supplies requester tag + network id. */
  currentAccount: () => Promise<{ tag: string; rollupId: string } | null>
  /** Live token metadata getter (the requested asset — currently BOLD). */
  getToken: () => Promise<{ address: string; symbol?: string; decimals: number } | null>
  logger?: Pick<Console, "log" | "warn">
}

/**
 * Build the `announce` function to install onto `RequestDelivery`. Returns a
 * function matching the stub's `(request) => Promise<void>` signature so the
 * existing call site in `usePaymentRequests.addOutgoing` stays unchanged.
 */
export function createRequestAnnounce(
  deps: RequestDeliveryDeps,
): (request: PaymentRequest) => Promise<void> {
  const logger = deps.logger ?? defaultLogger
  return async (request: PaymentRequest): Promise<void> => {
    // Link requests have no contact to announce to — they are fulfilled by the
    // link opener, and the outgoing row is persisted directly by the link flow.
    if (request.kind === "link") return

    const account = await deps.currentAccount()
    const token = await deps.getToken()
    if (!account?.tag || !account.rollupId || !token) {
      logger.log("[RequestDelivery] announce skipped — missing account/token context", {
        requestId: request.id,
      })
      return
    }

    let xmtpAddress: string | null
    try {
      xmtpAddress = await deps.resolveXmtpAddress(request.contactTag)
    } catch (err) {
      logger.warn("[RequestDelivery] tag resolve threw:", err)
      return
    }
    if (!xmtpAddress) {
      logger.log("[RequestDelivery] announce skipped — contact has no XMTP binding", {
        requestId: request.id,
        contactTag: request.contactTag,
      })
      return
    }

    // Prefer a persisted atomic amount; otherwise derive it from the USD number.
    const amountAtomic =
      request.amountAtomic ??
      BigInt(Math.round(request.amount * 10 ** token.decimals)).toString()

    const status = await deps.broadcaster.announce({
      recipientXmtpAddress: xmtpAddress,
      requestId: request.id,
      requesterTag: account.tag,
      amountAtomic,
      token,
      networkId: account.rollupId,
      note: request.note,
      expiresAt: request.expiresAt,
    })
    logger.log("[RequestDelivery] announce", { requestId: request.id, status: status.status })
  }
}
