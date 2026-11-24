/**
 * Request-row actions shared by the contact chat and the activity feed, over the session's
 * requests. Decline signals the requester over
 * XMTP, remind re-announces the stored row, cancel is a local status flip.
 */
import { WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import { requestAmountBucket, valueOf, type Session } from "@obsidion/front-core"
import { tokenDecimalsForNetwork } from "@obsidion/sdk"
import { verifyTag } from "@obsidion/wallet-features/engine/contacts/registryResolution"
import {
  announceOutgoingRequest,
  declineIncomingRequest,
} from "@obsidion/wallet-features/engine/contacts/requestFlow"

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
    broadcaster: session.page.platform.messaging.broadcaster(),
    resolveXmtpAddress: (tag) => resolveXmtpAddress(session, tag),
    networkId,
  })
  if (declined) {
    session.page.platform.telemetry.event("request_declined", {
      source: "contact",
      amount_bucket: requestAmountBucket(row?.amount ?? 0),
    })
  }
  return declined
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
  const target = await store.get(id)
  const broadcaster = session.page.platform.messaging.broadcaster()
  const networkId = valueOf(session.wallet)?.networkId
  if (!target || !broadcaster || !requesterTag || !tokenAddress || !networkId) return false
  const delivered = await announceOutgoingRequest(target, {
    broadcaster,
    resolveXmtpAddress: (tag) => resolveXmtpAddress(session, tag),
    requesterTag,
    networkId,
    token: {
      address: tokenAddress,
      symbol: WALLET_TOKEN_SYMBOL,
      decimals: tokenDecimalsForNetwork(session.network),
    },
  })
  if (delivered) await store.markReminded(id, session.page.now())
  return delivered
}
