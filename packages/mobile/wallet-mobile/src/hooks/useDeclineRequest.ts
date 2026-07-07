/**
 * Decline an incoming payment request from any surface: flip the local row,
 * then best-effort signal the requester over XMTP so their outgoing row shows
 * "Declined". Mirrors PaymentLandingScreen's decline; extracted so Home /
 * Activity / the request sheet share one implementation.
 */

import { useCallback, useMemo } from "react"
import { RequestBroadcaster, TagService, useAztecContext } from "@obsidion/front-core"

import { XmtpClientManager } from "../backend/xmtp/XmtpClientManager"
import { createXmtpSenderAdapter } from "../backend/xmtp/XmtpSenderAdapter"
import { ENS_GATEWAY_URL } from "../config"
import { RequestStorage } from "../utils/requestStorage"

export function useDeclineRequest() {
  const { rollupAddress } = useAztecContext()
  const tagService = useMemo(() => new TagService(ENS_GATEWAY_URL), [])
  const broadcaster = useMemo(
    () => new RequestBroadcaster(createXmtpSenderAdapter(XmtpClientManager.getInstance())),
    [],
  )

  return useCallback(
    async (id: string) => {
      const target = await RequestStorage.findById(id)
      await RequestStorage.setStatus(id, "declined")
      if (!target?.contactTag) return
      try {
        const resolved = await tagService.resolveL2(target.contactTag, rollupAddress ?? "")
        if ("retired" in resolved) return
        await broadcaster.signalDeclined({
          recipientXmtpAddress: resolved.xmtpAddress,
          requestId: id,
          networkId: rollupAddress ?? "",
        })
      } catch (err) {
        console.warn("[requests] request-declined signal failed", err)
      }
    },
    [tagService, broadcaster, rollupAddress],
  )
}
