/**
 * Recurring-request actions wired to the web singletons: create and announce, answer, and the
 * scheduler that turns due periods into request rows and reminds the payer.
 */
import {
  AppNotificationStore,
  getActiveNetworkId,
  RecurringRequestStorage,
  RequestStorage,
  recurringPeriodDueNotificationInput,
  resolveAssetConstants,
  startRecurringRequestScheduler,
  type RecurringRequest,
} from "@obsidion/front-core"
import type { RecurringInterval, RecurringStatus } from "@obsidion/sdk"
import { getConfig } from "../../../config/env"
import { webStorage } from "../../../platform/storage/WebStorageAdapter"
import { getRequestBroadcaster } from "../../../platform/xmtp/xmtpLifecycle"
import { resolveXmtpAddress } from "../../contacts/requestActions"
import { loadWalletIdentity } from "../../identity/walletIdentity"
import { announceSeries, answerSeries, newOutgoingSeries } from "./recurringRequestFlow"

function walletToken(tokenAddress: string) {
  const asset = resolveAssetConstants(getConfig().network).DAI
  return { address: tokenAddress, symbol: asset.symbol, decimals: asset.decimals }
}

/** Re-sends a stored outgoing series to its payer; whether it was delivered. */
export async function announceSeriesById(id: string, tokenAddress: string): Promise<boolean> {
  const series = await RecurringRequestStorage.get().findById(id)
  const broadcaster = getRequestBroadcaster()
  const requesterTag = loadWalletIdentity()?.handle
  if (!series || series.direction !== "outgoing" || !broadcaster || !requesterTag) return false
  return announceSeries(series, {
    broadcaster,
    resolveXmtpAddress,
    requesterTag,
    networkId: getActiveNetworkId()!,
    token: walletToken(tokenAddress),
  })
}

/** Stores a new outgoing series, then announces it in the background. Null for a bad amount. */
export async function createRecurringRequest(input: {
  contactTag: string
  amountText: string
  note?: string
  interval: RecurringInterval
  startAt: number
  count?: number
  tokenAddress: string
}): Promise<RecurringRequest | null> {
  const token = walletToken(input.tokenAddress)
  const series = newOutgoingSeries(input.contactTag, input.amountText, token.decimals, {
    ...input,
    networkId: getActiveNetworkId() ?? undefined,
  })
  if (!series) return null
  await RecurringRequestStorage.get().addIfAbsent(series)
  void announceSeriesById(series.id, input.tokenAddress)
  return series
}

export function answerSeriesById(id: string, answer: RecurringStatus): Promise<boolean> {
  return answerSeries(id, answer, {
    store: RecurringRequestStorage.get(),
    broadcaster: getRequestBroadcaster(),
    resolveXmtpAddress,
    networkId: getActiveNetworkId()!,
  })
}

/** Due periods become request rows; each one the payer owes also rings the bell. */
export function startRecurringRequests(): () => void {
  const notifications = AppNotificationStore.get(webStorage)
  return startRecurringRequestScheduler({
    series: RecurringRequestStorage.get(),
    requests: RequestStorage.get(),
    onDue: (row) => {
      if (row.direction !== "incoming") return
      void notifications
        .createIfAbsent(recurringPeriodDueNotificationInput(row, Date.now()))
        .catch((err) => console.warn("[recurringRequests] due notification failed", err))
    },
  })
}
