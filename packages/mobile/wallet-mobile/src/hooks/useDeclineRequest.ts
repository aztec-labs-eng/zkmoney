/**
 * Decline an incoming payment request from any surface: flip the local row,
 * then best-effort signal the requester over XMTP so their outgoing row shows
 * "Declined". Mirrors PaymentLandingScreen's decline; extracted so Home /
 * Activity / the request sheet share one implementation.
 *
 * Never rejects. Resolves true when the local flip applied (callers gate their
 * success UI on it); a failed XMTP signal still resolves true.
 */

import { useCallback, useMemo } from "react"
import { RequestBroadcaster, TagService, useAztecContext } from "@obsidion/front-core"

import { XmtpClientManager } from "../backend/xmtp/XmtpClientManager"
import { createXmtpSenderAdapter } from "../backend/xmtp/XmtpSenderAdapter"
import { ENS_GATEWAY_URL } from "../config"
import { RequestStorage, type PaymentRequest } from "../utils/requestStorage"

export function useDeclineRequest() {
  const { rollupAddress } = useAztecContext()
  const tagService = useMemo(() => new TagService(ENS_GATEWAY_URL), [])
  const broadcaster = useMemo(
    () => new RequestBroadcaster(createXmtpSenderAdapter(XmtpClientManager.getInstance())),
    [],
  )

  return useCallback(
    async (id: string): Promise<boolean> => {
      let target: PaymentRequest | null
      try {
        target = await RequestStorage.findById(id)
        await RequestStorage.setStatus(id, "declined")
      } catch (err) {
        console.warn("[requests] decline local flip failed", err)
        return false
      }
      if (!target?.contactTag) return true
      try {
        const resolved = await tagService.resolveL2(target.contactTag, rollupAddress ?? "")
        if ("retired" in resolved) return true
        await broadcaster.signalDeclined({
          recipientXmtpAddress: resolved.xmtpAddress,
          requestId: id,
          networkId: rollupAddress ?? "",
        })
      } catch (err) {
        console.warn("[requests] request-declined signal failed", err)
      }
      return true
    },
    [tagService, broadcaster, rollupAddress],
  )
}
