import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { WalletError } from "@obsidion/core/errors"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import {
  loadRecords,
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
import type {
  Money,
  Operations,
  Page,
  ReceiveCode,
  Session,
  Write,
} from "@obsidion/front-core/headless"

export type ShareableRequest = Pick<
  ReceiveCode,
  "requestId" | "url" | "amountAtomic" | "tokenDecimals"
>

export function codePayload(code: ShareableRequest): Uint8Array | undefined {
  const fragment = code.url.slice(code.url.indexOf("#") + 1)
  const bytes = base64UrlToBytes(fragment)
  return bytes.length > 0 && bytes.length <= MAX_LINK_PAYLOAD_BYTES ? bytes : undefined
}

export type AnnounceDeps = ClaimSponsorDeps & { session: { page: Pick<Page, "prover"> } }

export const BY_TASK: BegunOptions = { background: true }

export async function beginPublish(
  session: Pick<Session, "db" | "operations"> & { page: Pick<Page, "now"> },
  input: OperationInput,
  save: (w: Write) => Promise<boolean>,
  { background = false }: BegunOptions = {},
): Promise<void> {
  const { db, operations, page } = session
  const at = page.now()
  await loadRecords(operations.view)
  try {
    await db.write(async (w) => {
      if (!(await save(w)))
        throw new WalletError("unknown", `${input.operationId}: its version was saved first`)
      await operations.begin(background ? { ...input, background } : input, at, w)
      await operations.apply(input.operationId, { type: "handedOff", at }, w)
    })
  } catch (e) {
    operations.release(input.operationId)
    throw e
  }
}

export async function announceLink(
  deps: AnnounceDeps,
  kind: LinkKind,
  key: LinkKey,
  payloads: readonly Uint8Array[],
  op: OperationHandle,
) {
  const { operationId } = op
  const { wallet, account, contractService } = deps
  const user = account.getAddress()
  const sponsor = await deps.session.page.sponsors.context(deps, RAIL_REGISTERED)
  const { fpcAddress, fpcArtifact, railId, policy, subscribe } = sponsor
  const paying = sponsoredAccounts(sponsor, user)
  const announces = await linkAnnounceInteractions(wallet, contractService, kind, key, payloads)
  const innerCalls = (await Promise.all(announces.map((a) => a.request()))).flatMap((r) => r.calls)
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
  const submission = trackSubmission(deps.session.page.prover.progress, operationId)
  try {
    await wallet.sendTx(payload, {
      from: NO_FROM,
      sendMessagesAs: user,
      additionalScopes: paying.scopes,
      fee: claimFpcSponsoredFee(policy, innerCalls),
      operationId,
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
  if (subscribe) noteSubscribed({ session: deps.session, account }, fpcAddress, railId)
}

function chainOutcome(operations: Operations, operationId: string): Promise<void> {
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

export const requestLinkSummary = (amount: Money) =>
  amount.atomic > 0n ? `${requestAmountLabel(amount)} request link` : "Request link for any amount"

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
        await operations.apply(operationId, { type: "handedOff", at: session.page.now() })
        await announceLink(deps, LinkKind.Request, key, [bytes], op)
      },
    )
  } catch (e) {
    if (!(e instanceof TxInFlightError)) throw e
    await chainOutcome(operations, operationId)
  }
}

export async function resolveShortRequest(
  node: Pick<AztecNode, "getPrivateLogsByTags">,
  contractService: ContractClasses,
  seed: Uint8Array,
): Promise<string | undefined> {
  const [first] = await findLinkPayloads(node, contractService, LinkKind.Request, seed)
  return first && bytesToBase64Url(first.bytes)
}
