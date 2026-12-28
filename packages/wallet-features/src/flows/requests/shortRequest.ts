import { bestEffort } from "@obsidion/core/errors"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import {
  allowanceCovers,
  decodeRequestInline,
  deriveAllowanceState,
  readSponsoredAllowance,
  requestLinkOperationId,
  TxInFlightError,
  type Money,
  type Page,
  type ReceiveCode,
} from "@obsidion/front-core/headless"
import {
  base64UrlToBytes,
  bytesToBase64Url,
  type ContractClasses,
  findLinkPayloads,
  linkAnnounceInteractions,
  type LinkKey,
  LinkKind,
  MAX_LINK_PAYLOAD_BYTES,
} from "@obsidion/sdk"
import { requestAmountLabel } from "../../format"
import { runOperation, type RunSession } from "../../operations/operations"
import { flowCancelled } from "../../operations/flowCancelled"
import {
  chainOutcome,
  sendSponsored,
  type SponsoredDeps,
  type SponsoredOp,
} from "../operations/sponsoredSend"
import { giftVouchers, voucherSponsor } from "./requestVouchers"

/** What a short link publishes: a request, its full link and its amount. A Receive code is one. */
export type ShareableRequest = Pick<
  ReceiveCode,
  "requestId" | "url" | "amountAtomic" | "tokenDecimals"
>

/** A code's fragment as the bytes its short link announces, or undefined when they don't fit. */
export function codePayload(code: ShareableRequest): Uint8Array | undefined {
  const fragment = code.url.slice(code.url.indexOf("#") + 1)
  const bytes = base64UrlToBytes(fragment)
  return bytes.length > 0 && bytes.length <= MAX_LINK_PAYLOAD_BYTES ? bytes : undefined
}

/** Publish payloads signed by a link's key: one sponsored call each, in one tx. */
export async function announceLink(
  deps: SponsoredDeps,
  kind: LinkKind,
  key: LinkKey,
  payloads: readonly Uint8Array[],
  op: SponsoredOp,
): Promise<void> {
  const { wallet, contractService } = deps
  await sendSponsored(
    deps,
    await linkAnnounceInteractions(wallet, contractService, kind, key, payloads),
    op,
  )
}

/** A request link as an operation's one line, after its verb ("Publishing"). */
export const requestLinkSummary = (amount: Money) =>
  amount.atomic > 0n ? `${requestAmountLabel(amount)} request link` : "Request link for any amount"

/**
 * What gives the payer of the link that carries `bytes` a voucher; undefined for a link that lists no
 * other way to pay, a deployment with no vouchers, or an allowance too low for the link and a voucher.
 */
async function linkVoucher(deps: SponsoredDeps, bytes: Uint8Array) {
  const { requestId, payDetails } = decodeRequestInline(bytesToBase64Url(bytes))
  if (!payDetails?.methods.length) return undefined
  const voucher = await voucherSponsor(deps.session.page, deps)
  if (!voucher) return undefined
  const { allowance } = await readSponsoredAllowance(deps)
  if (!allowanceCovers(deriveAllowanceState(allowance), 2)) return undefined
  return giftVouchers(deps, voucher, [requestId])
}

/**
 * Publish a code as an operation the bell lists; resolves once the chain includes it. A link that
 * lists other ways to pay goes out with a voucher for its payer, or without one when that fails.
 */
export async function publishCode(
  session: RunSession & { page: Pick<Page, "platform"> },
  deps: SponsoredDeps,
  requestId: string,
  key: LinkKey,
  bytes: Uint8Array,
  amount: Money,
): Promise<void> {
  const operationId = requestLinkOperationId(requestId)
  const summary = requestLinkSummary(amount)
  const { operations } = session
  try {
    await runOperation(
      session,
      flowCancelled(session.page.platform),
      { operationId, flow: "request-link", summary },
      async (op) => {
        // No screen waits on it, so the bell reports how it ends.
        await operations.apply(operationId, { type: "handedOff", at: session.page.now() })
        const gift = await bestEffort("paylink.voucherUnread", linkVoucher(deps, bytes))
        const { wallet, contractService } = deps
        const announce = await linkAnnounceInteractions(
          wallet,
          contractService,
          LinkKind.Request,
          key,
          [bytes],
        )
        await sendSponsored(deps, [...announce, ...(gift?.calls ?? [])], op, gift?.scopes)
      },
    )
  } catch (e) {
    if (!(e instanceof TxInFlightError)) throw e
    await chainOutcome(operations, operationId)
  }
}

/**
 * The fragment a short request link stands for, or undefined until its announce tx lands. Only
 * what the link's key signed counts, so a link holder cannot redirect it.
 */
export async function resolveShortRequest(
  node: Pick<AztecNode, "getPrivateLogsByTags">,
  contractService: ContractClasses,
  seed: Uint8Array,
): Promise<string | undefined> {
  const [first] = await findLinkPayloads(node, contractService, LinkKind.Request, seed)
  return first && bytesToBase64Url(first.bytes)
}
