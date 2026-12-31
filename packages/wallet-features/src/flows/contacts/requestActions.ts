/**
 * Request-row actions shared by the contact chat and the activity feed, over the session's
 * requests. Decline signals the requester over XMTP, remind re-announces the stored row, and cancel
 * signals the payer of a request sent to a contact.
 */
import { WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import {
  requestAmountBucket,
  valueOf,
  type Page,
  type Requests,
  type Session,
} from "@obsidion/front-core/headless"
import { tokenDecimalsForNetwork } from "@obsidion/sdk"
import { requestBroadcaster } from "./inbox"
import { verifyTag } from "./registryResolution"
import {
  announceOutgoingRequest,
  cancelOutgoingRequest,
  declineIncomingRequest,
} from "./requestFlow"

export async function resolveXmtpAddress(
  session: { page: Page },
  tag: string,
): Promise<string | null> {
  return (await verifyTag(session.page, tag))?.xmtpAddress ?? null
}

type RequestSession = Pick<Session, "wallet" | "network" | "xmtpClient"> & {
  page: Page
  requests: Requests
}

export async function declineRequestById(session: RequestSession, id: string): Promise<boolean> {
  const { requests, wallet } = session
  // The wire value peers compare on receive.
  const networkId = valueOf(wallet)?.networkId
  if (!networkId) return false
  const row = await requests.get(id)
  const declined = await declineIncomingRequest(id, {
    store: requests,
    broadcaster: requestBroadcaster(session),
    resolveXmtpAddress: (tag) => resolveXmtpAddress(session, tag),
    networkId,
  })
  if (declined) {
    session.page.platform.telemetry.event("request_declined", {
      source: "contact",
      amount_bucket: row ? requestAmountBucket(BigInt(row.amountAtomic), row.tokenDecimals) : "any",
      ...(row?.splitShare && { split: true }),
    })
  }
  return declined
}

export async function cancelRequestById(session: RequestSession, id: string): Promise<boolean> {
  return cancelOutgoingRequest(id, {
    store: session.requests,
    broadcaster: requestBroadcaster(session),
    resolveXmtpAddress: (tag) => resolveXmtpAddress(session, tag),
    networkId: valueOf(session.wallet)?.networkId,
    now: () => session.page.now(),
  })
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
  const broadcaster = requestBroadcaster(session)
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
