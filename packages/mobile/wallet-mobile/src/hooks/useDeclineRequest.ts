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
import { RequestBroadcaster, useAztecContext } from "@obsidion/front-core"

import { XmtpClientManager } from "../backend/xmtp/XmtpClientManager"
import { createXmtpSenderAdapter } from "../backend/xmtp/XmtpSenderAdapter"
import { resolveTagViaRegistry } from "../platform/oxide/registryTagResolution"
import { RequestStorage, type PaymentRequest } from "../utils/requestStorage"
import { logger } from "@obsidion/front-core"

export function useDeclineRequest() {
  const { rollupAddress } = useAztecContext()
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
        logger.warn("[requests] decline local flip failed", err)
        return false
      }
      if (!target?.contactTag) return true
      try {
        const resolution = await resolveTagViaRegistry(target.contactTag)
        if (resolution.status !== "resolved" || !resolution.xmtpAddress) return true
        await broadcaster.signalDeclined({
          recipientXmtpAddress: resolution.xmtpAddress,
          requestId: id,
          networkId: rollupAddress ?? "",
        })
      } catch (err) {
        logger.warn("[requests] request-declined signal failed", err)
      }
      return true
    },
    [broadcaster, rollupAddress],
  )
}
