import { NO_FROM } from "@aztec-labs/aztec.js/account"
import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { ContractFunctionInteraction } from "@aztec-labs/aztec.js/contracts"
import { bestEffort, WalletError } from "@obsidion/core/errors"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import {
  allowanceCovers,
  decodeRequestInline,
  deriveAllowanceState,
  loadRecords,
  readSponsoredAllowance,
  requestLinkOperationId,
  trackSubmission,
  TxInFlightError,
  noteSubscribed,
  type ClaimSponsorDeps,
} from "@obsidion/front-core/headless"
import {
  RAIL_REGISTERED,
  base64UrlToBytes,
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  bytesToBase64Url,
  claimFpcSponsoredFee,
  type ClaimSponsorContext,
  type ContractClasses,
  findLinkPayloads,
  linkAnnounceInteractions,
  type LinkKey,
  LinkKind,
  MAX_LINK_PAYLOAD_BYTES,
  sponsoredAccounts,
} from "@obsidion/sdk"
import { requestAmountLabel } from "../../format"
import {
  runOperation,
  type BegunOptions,
  type OperationHandle,
  type OperationInput,
  type RunSession,
} from "../../operations/operations"
import { flowCancelled } from "../../operations/flowCancelled"
import { giftVouchers, voucherSponsor } from "./requestVouchers"
import type {
  Money,
  Operations,
  Page,
  ReceiveCode,
  Session,
  Write,
} from "@obsidion/front-core/headless"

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

/** The sponsor's deps, with the prover the announce tx reports its progress to. */
export type AnnounceDeps = ClaimSponsorDeps & { session: { page: Pick<Page, "prover"> } }

/** A Task's publish: it waits behind the user's transactions, and the bell never lists it. */
export const BY_TASK: BegunOptions = { background: true }

/**
 * Commits `save`, a link record's next version, and begins `input`, its publish, in one write. The
 * publish is handed off at once: no screen waits on it, so the bell reports how a user's ends, and a
 * tab that closes before it proves fails it rather than dropping it, so its owner publishes it
 * again. A Task's publish is `background`: the bell never lists it, and `runBegunOperation` sends
 * it behind the user's transactions. When `save` resolves false, another save took the version
 * first, and nothing commits.
 */
export async function beginPublish(
  session: Pick<Session, "db" | "operations"> & { page: Pick<Page, "now"> },
  input: OperationInput,
  save: (w: Write) => Promise<boolean>,
  { background = false }: BegunOptions = {},
): Promise<void> {
  const { db, operations, page } = session
  const at = page.now()
  // Opened outside the write: each store opens through a write of its own.
  await loadRecords(operations.view)
  try {
    await db.write(async (w) => {
      if (!(await save(w)))
        throw new WalletError("unknown", `${input.operationId}: its version was saved first`)
      await operations.begin(background ? { ...input, background } : input, at, w)
      await operations.apply(input.operationId, { type: "handedOff", at }, w)
    })
  } catch (e) {
    // Never saved: this page runs nothing under it.
    operations.release(input.operationId)
    throw e
  }
}

/** What a sponsored send tells its Operation: its hash, saved before the node takes the tx. */
type SponsoredOp = Pick<OperationHandle, "operationId" | "sent">

/**
 * Sends `interactions` in one tx, with no passkey. The account's FPC subscription pays, folded into
 * this tx when the account has none yet. `scopes` are the other keys the calls read notes of.
 */
export async function sendSponsored(
  deps: AnnounceDeps,
  interactions: readonly ContractFunctionInteraction[],
  op: SponsoredOp,
  scopes: readonly AztecAddress[] = [],
): Promise<void> {
  const { wallet, account, session } = deps
  const sponsor = await session.page.sponsors.context(deps, RAIL_REGISTERED)
  const { page } = session
  await sendSponsoredBy({ wallet, page }, sponsor, account.getAddress(), interactions, op, scopes)
  if (sponsor.subscribe) noteSubscribed({ session, account }, sponsor.fpcAddress, sponsor.railId)
}

/** Sends `interactions` in one tx from `user`, which `sponsor` pays for. */
export async function sendSponsoredBy(
  { wallet, page }: Pick<AnnounceDeps, "wallet"> & { page: Pick<Page, "prover"> },
  sponsor: ClaimSponsorContext,
  user: AztecAddress,
  interactions: readonly ContractFunctionInteraction[],
  op: SponsoredOp,
  scopes: readonly AztecAddress[] = [],
): Promise<void> {
  const { operationId } = op
  const { fpcAddress, fpcArtifact, railId, policy, subscribe } = sponsor
  const paying = sponsoredAccounts(sponsor, user)
  const innerCalls = (await Promise.all(interactions.map((i) => i.request()))).flatMap(
    (r) => r.calls,
  )
  // Each call here matches the rail's `ByAny` entry: no class witness.
  const common = {
    fpcAddress,
    fpcArtifact,
    railId,
    policy,
    ...paying.args,
    innerCalls,
    classWitnesses: [],
  }
  const payload = subscribe
    ? await buildClaimSubscribePayload({ ...common, gate: subscribe.gate })
    : await buildClaimSponsorPayload(common)
  const submission = trackSubmission(page.prover.progress, operationId)
  try {
    // The acting account tags the tx, so the FPC's refreshed SubscriptionNote stays discoverable.
    await wallet.sendTx(payload, {
      from: NO_FROM,
      sendMessagesAs: user,
      additionalScopes: [...paying.scopes, ...scopes],
      fee: claimFpcSponsoredFee(policy, innerCalls),
      operationId,
      // The operation is this tx's only record: one that did not save the hash sends nothing.
      onTxHash: op.sent,
    })
  } catch (e) {
    const inFlight = await submission.survived(wallet.node)
    // eslint-disable-next-line no-restricted-syntax -- ZKM-1671
    if (inFlight) throw new TxInFlightError(inFlight, e)
    throw e
  } finally {
    submission.stop()
  }
}

/** Publish payloads signed by a link's key: one sponsored call each, in one tx. */
export async function announceLink(
  deps: AnnounceDeps,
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

/** Resolves once the chain settles a sent operation; rejects once it fails. */
export function chainOutcome(operations: Operations, operationId: string): Promise<void> {
  const { view } = operations
  return new Promise((resolve, reject) => {
    const check = () => {
      const record = view.get().records.find((r) => r.operationId === operationId)
      if (record?.state === "settled") resolve()
      else if (!record || record.state === "failed")
        reject(new WalletError("tx.failed", record?.failure?.code ?? record?.cause ?? "dropped"))
      else return
      off()
    }
    const off = view.subscribe(check)
    check()
  })
}

/** A request link as an operation's one line, after its verb ("Publishing"). */
export const requestLinkSummary = (amount: Money) =>
  amount.atomic > 0n ? `${requestAmountLabel(amount)} request link` : "Request link for any amount"

/**
 * What gives the payer of the link that carries `bytes` a voucher; undefined for a link that lists no
 * other way to pay, a deployment with no vouchers, or an allowance too low for the link and a voucher.
 */
async function linkVoucher(deps: AnnounceDeps, bytes: Uint8Array) {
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
  deps: AnnounceDeps,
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
