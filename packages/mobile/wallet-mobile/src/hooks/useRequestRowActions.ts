/**
 * Shared row/card action dispatcher for payment-request and sent-paylink rows
 * (Home pending tab + Activity). Switches on the action ids emitted by
 * transformPaymentRequests / transformTransactions.
 */

import { useCallback } from "react"
import { Share } from "react-native"
import { useRouter } from "expo-router"
import { buildRequestShareUrl, paylinkLandingBaseUrl, useAztecContext } from "@obsidion/front-core"
import { Network } from "@obsidion/core/constants"

import type { NativeHomeTransactionDTO } from "../../modules/native-ui"
import { useRequestResult } from "../requests/RequestResultProvider"
import { RequestDelivery, RequestStorage } from "../utils/requestStorage"
import { useDeclineRequest } from "./useDeclineRequest"
import { logger } from "@/utils/logger"

interface UseRequestRowActionsArgs {
  /** Bare current-user tag — requester identity for the share re-mint. */
  userTag: string
  /** Row lookup for paylink actions (refund / share-link). */
  findRow: (id: string) => NativeHomeTransactionDTO | undefined
  startRefund: (claimURL: string, amount: string) => void
}

export function useRequestRowActions({ userTag, findRow, startRefund }: UseRequestRowActionsArgs) {
  const router = useRouter()
  const declineRequest = useDeclineRequest()
  const requestResult = useRequestResult()
  const { currentNetwork } = useAztecContext()

  const run = useCallback(
    async (id: string, actionId: string) => {
      switch (actionId) {
        case "send":
          router.navigate({ pathname: "/(tabs)/payments", params: { openRequestId: id } })
          return
        case "decline":
          if (await declineRequest(id)) requestResult.show("Request declined", "declined")
          return
        case "cancel":
          await RequestStorage.setStatus(id, "cancelled")
          return
        case "remind": {
          const target = await RequestStorage.findById(id)
          if (target) {
            // Delivery is fire-and-forget/best-effort (announce never throws and
            // returns nothing meaningful), so the confirmation is optimistic.
            void RequestDelivery.announce(target)
            requestResult.show("Reminder sent!", "sent")
          }
          return
        }
        case "share": {
          const target = await RequestStorage.findById(id)
          const baseUrl = paylinkLandingBaseUrl(currentNetwork?.type ?? Network.TESTNET)
          const url = target ? buildRequestShareUrl(target, userTag, baseUrl) : null
          if (url) await Share.share({ message: url })
          return
        }
        case "refund": {
          const row = findRow(id)
          if (row?.paylink?.claimURL) startRefund(row.paylink.claimURL, row.amountFormatted ?? "")
          return
        }
        case "share-link": {
          const row = findRow(id)
          if (row?.paylink?.claimURL) await Share.share({ message: row.paylink.claimURL })
          return
        }
      }
    },
    [router, declineRequest, requestResult, userTag, findRow, startRefund, currentNetwork?.type],
  )

  const onTransactionAction = useCallback(
    (event: { nativeEvent: { id: string; actionId: string } }) =>
      void run(event.nativeEvent.id, event.nativeEvent.actionId).catch((err) =>
        logger.warn("[requests] row action failed", err),
      ),
    [run],
  )

  const onRequestCardAction = useCallback(
    (event: { nativeEvent: { id: string; action: "send" | "decline" } }) =>
      void run(event.nativeEvent.id, event.nativeEvent.action).catch((err) =>
        logger.warn("[requests] card action failed", err),
      ),
    [run],
  )

  return { onTransactionAction, onRequestCardAction }
}
