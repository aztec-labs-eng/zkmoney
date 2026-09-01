import { useCallback, useEffect, useState } from "react"
import { Fr } from "@aztec/aztec.js/fields"
import {
  RequestStorage,
  RequestDelivery,
  subscribeToRequestChanges,
  type PaymentRequest,
} from "../utils/requestStorage"
import { logger } from "@/utils/logger"

interface AddOutgoingArgs {
  contactTag: string
  amount: number
  asset: string
  /** Exact base units for the entered amount, precomputed at the origin so
   *  delivery broadcasts it instead of re-deriving via lossy float math. */
  amountAtomic?: string
  tokenDecimals?: number
}

/**
 * Owns the local payment-request store: held state, lifecycle, status
 * mutations, and the "add outgoing" pipeline shared with the payment flow.
 *
 * `addOutgoing` awaits `refresh()` before resolving — callers (and
 * `usePaymentFlow`) rely on `requests` being up-to-date by the time the
 * promise resolves so the new bubble is in the chat by the time success UI
 * renders. Delivery to the contact (`RequestDelivery.announce`) is best-effort
 * and independent of the local row, so it fires in the background rather than
 * blocking the return to the chat.
 */
export function usePaymentRequests() {
  const [requests, setRequests] = useState<PaymentRequest[]>([])

  const refresh = useCallback(async () => {
    setRequests(await RequestStorage.list())
  }, [])

  useEffect(() => {
    refresh().catch(console.warn)
  }, [refresh])

  useEffect(() => subscribeToRequestChanges(() => void refresh().catch(console.warn)), [refresh])

  const addOutgoing = useCallback(
    async ({
      contactTag,
      amount,
      asset,
      amountAtomic,
      tokenDecimals,
    }: AddOutgoingArgs): Promise<PaymentRequest> => {
      const request: PaymentRequest = {
        // A field: the fulfilling send carries it in the on-chain `Transfer.meta`.
        id: Fr.random().toString(),
        contactTag,
        amount,
        asset,
        direction: "outgoing",
        status: "pending",
        createdAt: Date.now(),
        ...(amountAtomic !== undefined && { amountAtomic }),
        ...(tokenDecimals !== undefined && { tokenDecimals }),
      }
      await RequestStorage.add(request)
      void RequestDelivery.announce(request).catch((err) =>
        logger.warn("[PaymentRequests] announce failed:", err),
      )
      await refresh()
      return request
    },
    [refresh],
  )

  const cancel = useCallback(
    async (event: { nativeEvent: { id: string } }) => {
      await RequestStorage.setStatus(event.nativeEvent.id, "cancelled")
      await refresh()
    },
    [refresh],
  )

  const decline = useCallback(
    async (event: { nativeEvent: { id: string } }) => {
      await RequestStorage.setStatus(event.nativeEvent.id, "declined")
      await refresh()
    },
    [refresh],
  )

  const findById = useCallback(
    (id: string): PaymentRequest | undefined => requests.find((r) => r.id === id),
    [requests],
  )

  return { requests, refresh, addOutgoing, cancel, decline, findById }
}
