/**
 * Request-row actions shared by the contact chat and the activity feed, over the session's requests.
 * A decline tells the requester, a retry sends a failed request again, and a cancel stays on the
 * device.
 */
import { WalletError } from "@obsidion/core/errors"
import { requestAmountBucket, type Page, type Requests } from "@obsidion/front-core/headless"
import { sendDecline, sendRequest, type PostSession } from "../requests/requestPosts"

/** Declines a pending request to the account; false when it is no longer pending. */
export async function declineRequestById(session: PostSession, id: string): Promise<boolean> {
  const row = (await session.requests.all()).find((r) => r.id === id)
  const saved = await session.requests.get(id)
  if (!saved || row?.direction !== "incoming" || row.status !== "pending") return false
  await sendDecline(session, saved)
  session.page.platform.telemetry.event("request_declined", {
    source: "contact",
    amount_bucket: requestAmountBucket(BigInt(saved.amountAtomic), saved.tokenDecimals),
    ...(saved.splitShare && { split: true }),
  })
  return true
}

export async function cancelRequestById(
  session: { page: Page; requests: Requests },
  id: string,
): Promise<boolean> {
  const { applied } = await session.requests.cancel(id, session.page.now())
  return applied
}

/** Sends a request that failed to go out again. */
export async function retryRequestById(session: PostSession, id: string): Promise<void> {
  const row = await session.requests.get(id)
  if (!row) throw new WalletError("request.undelivered", id)
  await sendRequest(session, row)
}
