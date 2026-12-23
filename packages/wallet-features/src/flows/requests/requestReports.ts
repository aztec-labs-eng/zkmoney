/**
 * How a payer tells a request's requester that they paid another way: one post under the request's
 * id. It waits for the requester to confirm it, on a plain request as on a split share. An account
 * sends it on its own allowance. A payer with no account sends it on the link's voucher.
 */
import { WalletError } from "@obsidion/core/errors"
import {
  chainOf,
  encodeRequestMessage,
  signerKitOf,
  TxInFlightError,
} from "@obsidion/front-core/headless"
import {
  answerPost,
  claimFpcSubscriptionUses,
  fillerPost,
  noticeboardPostInteractions,
} from "@obsidion/sdk"
import { fmt } from "../../fmt"
import { flowCancelled } from "../../operations/flowCancelled"
import { runOperation, type OperationHandle } from "../../operations/operations"
import copy from "./requestReports.copy"
import { requestPayer, voucherSponsor } from "./requestVouchers"
import type { ShortLinkSession } from "./shortLinks"
import { chainOutcome, sendSponsored, sendSponsoredBy } from "../operations/sponsoredSend"

/** Which request a report is about, and who hears it. */
export interface RequestReport {
  requestId: string
  requesterTag: string
}

/** What tells the requester; a test or a demo replaces the session's. */
export interface RequestReports {
  paidAnotherWay(report: RequestReport, method: number): Promise<void>
}

/** Tells the requester the payer paid `report.requestId` with their pay method `method`. */
async function reportPaidAnotherWay(
  session: ShortLinkSession,
  { requestId, requesterTag }: RequestReport,
  method: number,
): Promise<void> {
  const operationId = `request-report_${requestId}`
  try {
    await runOperation(
      session,
      flowCancelled(session.page.platform),
      { operationId, flow: "request-report", summary: `@${requesterTag}` },
      async (op) => {
        const posts = [
          await answerPost(requestId, encodeRequestMessage({ type: "paidAnotherWay", method })),
          await fillerPost(),
        ]
        if (!session.account) return sendOnVoucher(session, requestId, posts, op)
        const kit = await signerKitOf(session)
        const calls = await noticeboardPostInteractions(kit.wallet, kit.contractService, posts)
        await sendSponsored({ session, ...kit }, calls, op)
      },
    )
  } catch (error) {
    // A page that closed after the send left its Operation sent, and the chain decides that one.
    const sent = error instanceof WalletError && error.code === "operation.sent"
    if (!sent && !(error instanceof TxInFlightError)) throw error
    await chainOutcome(session.operations, operationId)
  }
}

/** What a payer tells requesters from `session`: a visitor's, or an account's. */
export const requestReports = (session: ShortLinkSession): RequestReports => ({
  paidAnotherWay: (report, method) => reportPaidAnotherWay(session, report, method),
})

/** Sends `posts` as the key request `requestId` gives its payer, on the voucher that key holds. */
async function sendOnVoucher(
  { page, ...session }: ShortLinkSession,
  requestId: string,
  posts: Parameters<typeof noticeboardPostInteractions>[2],
  op: Pick<OperationHandle, "operationId" | "sent">,
): Promise<void> {
  const chain = await chainOf(session)
  const { wallet, contractService } = chain
  const sponsor = await voucherSponsor(page, chain)
  if (!sponsor) throw new WalletError("paylink.voucherSpent", "this deployment has no vouchers")
  const { fpcAddress, fpcArtifact, railId } = sponsor
  const payer = await requestPayer(wallet, requestId)
  const { value: uses } = await wallet.atAnchor(
    () => claimFpcSubscriptionUses(wallet, fpcAddress, fpcArtifact, payer, railId),
    { fresh: true },
  )
  if (uses === 0) throw new WalletError("paylink.voucherSpent", `no voucher left for ${requestId}`)
  const calls = await noticeboardPostInteractions(wallet, contractService, posts)
  await sendSponsoredBy({ wallet, page }, sponsor, payer, calls, op)
}

/** What a payer reads when the link has no voucher to report with; undefined for any other error. */
export const noVoucherCopy = (error: unknown, tag: string): string | undefined =>
  error instanceof WalletError && error.code === "paylink.voucherSpent"
    ? fmt(copy.noVoucher, { tag })
    : undefined
