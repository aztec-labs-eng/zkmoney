/**
 * Request-row actions shared by the contact chat and the activity feed, over the session's
 * requests. Decline signals the requester over
 * XMTP, remind re-announces the stored row, cancel is a local status flip. Paid another way tells
 * the requester over XMTP and fails when it can't.
 */
import { WalletError } from "@obsidion/core/errors"
import { normalizeTag, resolveAssetConstants, valueOf } from "@obsidion/front-core"
import { isDemoMode } from "../../dev/demoFlag"
import { fireEvent, requestAmountBucket } from "../../lib/analytics"
import type { Session } from "../../session/session"
import {
  getRequestBroadcaster,
  getXmtpUiState,
  xmtpUnavailableCode,
} from "../../platform/xmtp/xmtpLifecycle"
import { verifyTag } from "./registryResolution"
import {
  announceOutgoingRequest,
  declineIncomingRequest,
  tellPaidAnotherWay,
  type PaidAnotherWayTarget,
} from "./requestFlow"

export async function resolveXmtpAddress(
  session: Pick<Session, "page">,
  tag: string,
): Promise<string | null> {
  return (await verifyTag(session.page, tag))?.xmtpAddress ?? null
}

type RequestSession = Pick<Session, "requests" | "wallet" | "network" | "page">

export async function declineRequestById(session: RequestSession, id: string): Promise<boolean> {
  const { requests, wallet } = session
  // The wire value peers compare on receive.
  const networkId = valueOf(wallet)?.networkId
  if (!networkId) return false
  const row = await requests.get(id)
  const declined = await declineIncomingRequest(id, {
    store: requests,
    broadcaster: getRequestBroadcaster(),
    resolveXmtpAddress: (tag) => resolveXmtpAddress(session, tag),
    networkId,
  })
  if (declined) {
    fireEvent("request_declined", {
      source: "contact",
      amount_bucket: requestAmountBucket(row?.amount ?? 0),
    })
  }
  return declined
}

/**
 * Tells the requester this account paid `target` another way; throws when it did not reach them.
 * The account's own row for it, when it has one, then reads "to confirm". A target with no network
 * is on this wallet's.
 */
export async function paidAnotherWay(
  session: RequestSession & Pick<Session, "identity">,
  target: PaidAnotherWayTarget,
): Promise<void> {
  const payerTag = normalizeTag(session.identity.get().value?.handle ?? "")
  // The wire value peers compare on receive.
  const networkId = target.networkId || valueOf(session.wallet)?.networkId
  if (!payerTag || !networkId) throw new WalletError("wallet.notReady", "no tag or network")
  // Demo mounts no XMTP; the claim is recorded without a delivery.
  if (import.meta.env.DEV && isDemoMode()) {
    await session.requests.claimPaidAnotherWay(target.id, payerTag, Date.now())
    return
  }
  const broadcaster = getRequestBroadcaster()
  if (!broadcaster) throw new WalletError(xmtpUnavailableCode(getXmtpUiState()))
  await tellPaidAnotherWay(
    { ...target, networkId },
    {
      store: session.requests,
      broadcaster,
      resolveXmtpAddress: (tag) => resolveXmtpAddress(session, tag),
      payerTag,
      now: Date.now(),
    },
  )
}

/** {@link paidAnotherWay} for a request made to this account, by its id. */
export async function paidAnotherWayById(
  session: RequestSession & Pick<Session, "identity">,
  id: string,
): Promise<void> {
  const row = await session.requests.get(id)
  if (row?.direction !== "incoming") throw new WalletError("unknown", "no request to claim")
  await paidAnotherWay(session, {
    id,
    requesterTag: row.contactTag,
    networkId: row.networkId ?? "",
  })
}

export async function cancelRequestById(session: RequestSession, id: string): Promise<boolean> {
  const { applied } = await session.requests.cancel(id)
  return applied
}

/**
 * Re-announce a stored outgoing request over XMTP, recording the reminder once it is delivered.
 * `requesterTag` is the identity's, and `tokenAddress` comes from the session's token.
 */
export async function remindRequestById(
  session: RequestSession,
  id: string,
  requesterTag: string | undefined,
  tokenAddress?: string,
): Promise<boolean> {
  const store = session.requests
  // Demo mounts no XMTP; the reminder is acknowledged without a delivery.
  if (import.meta.env.DEV && isDemoMode()) {
    await store.markReminded(id, Date.now())
    return true
  }
  const target = await store.get(id)
  const broadcaster = getRequestBroadcaster()
  const networkId = valueOf(session.wallet)?.networkId
  if (!target || !broadcaster || !requesterTag || !tokenAddress || !networkId) return false
  const walletAsset = resolveAssetConstants(session.network).DAI
  const delivered = await announceOutgoingRequest(target, {
    broadcaster,
    resolveXmtpAddress: (tag) => resolveXmtpAddress(session, tag),
    requesterTag,
    networkId,
    token: { address: tokenAddress, symbol: walletAsset.symbol, decimals: walletAsset.decimals },
  })
  if (delivered) await store.markReminded(id, Date.now())
  return delivered
}
