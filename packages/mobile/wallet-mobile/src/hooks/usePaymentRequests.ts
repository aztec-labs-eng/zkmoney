import { useCallback, useEffect, useState } from "react"
import {
  RequestStorage,
  RequestDelivery,
  subscribeToRequestChanges,
  type PaymentRequest,
} from "../utils/requestStorage"

interface AddOutgoingArgs {
  contactTag: string
  amount: number
  asset: string
}

/**
 * Owns the local payment-request store: held state, lifecycle, status
 * mutations, and the "add outgoing" pipeline shared with the payment flow.
 *
 * `addOutgoing` awaits `refresh()` before resolving — callers (and
 * `usePaymentFlow`) rely on `requests` being up-to-date by the time the
 * promise resolves so the new bubble is in the chat by the time success UI
 * renders.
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
    async ({ contactTag, amount, asset }: AddOutgoingArgs): Promise<PaymentRequest> => {
      const request: PaymentRequest = {
        id: `req-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        contactTag,
        amount,
        asset,
        direction: "outgoing",
        status: "pending",
        createdAt: Date.now(),
      }
      await RequestStorage.add(request)
      await RequestDelivery.announce(request)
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
