/**
 * Requests, their declines and a split's shares go out as encrypted posts on the Noticeboard. Each
 * send is one sponsored tx with no passkey, saved as an Operation before it proves.
 */
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { bestEffort, WalletError } from "@obsidion/core/errors"
import {
  encodeRequestMessage,
  loadRecords,
  operationRows,
  signerKitOf,
  task,
  type OperationRecord,
  type Page,
  type PaymentRequest,
  type RegistrationSeedStores,
  type RequestMessage,
  type Requests,
  type Session,
  type StoredRequest,
  type Task,
} from "@obsidion/front-core/headless"
import {
  AccountMessages,
  fillerPost,
  noticeboardPostInteractions,
  type NoticeboardPost,
} from "@obsidion/sdk"
import { flowCancelled } from "../../operations/flowCancelled"
import {
  runBegunOperation,
  type OperationHandle,
  type RunSession,
} from "../../operations/operations"
import { payeeName } from "../../contactName"
import { requestAmountLabel } from "../../format"
import { resolveTagForCommit } from "./registryResolution"
import { beginPublish, sendSponsored, type SponsoredDeps } from "../operations/sponsoredSend"

/** What a post reads of the session. */
export type PostSession = RunSession &
  SponsoredDeps["session"] &
  Pick<
    Session,
    "wallet" | "account" | "contractService" | "db" | "identity" | "transfers" | "contacts"
  > & {
    auth: Pick<RegistrationSeedStores["auth"], "getSecretKey">
    page: Page
    requests: Requests
  }

type SignerKit = Awaited<ReturnType<typeof signerKitOf>>

/** The account's transfers: the ones the chain shows, and the ones this device sent. */
async function transferRows({ transfers, operations }: Pick<Session, "transfers" | "operations">) {
  const sent = operationRows({
    records: await loadRecords(operations.view),
    loaded: true,
    failed: false,
  })
  return [...(await transfers.all()), ...sent.records]
}

/** The accounts on the other side of the account's transfers, or of the `landed` ones alone. */
export async function transferPeople(
  session: Pick<Session, "transfers" | "operations">,
  { landed = false } = {},
): Promise<string[]> {
  return (await transferRows(session)).flatMap((row) => {
    if (row.action !== "send" && row.action !== "receive") return []
    if (landed && row.status !== "success") return []
    const { senderL2Address, recipientL2Address, to } = row as {
      senderL2Address?: string
      recipientL2Address?: string
      to?: string
    }
    const person = row.action === "send" ? recipientL2Address ?? to : senderL2Address
    return person && /^0x[0-9a-f]{64}$/i.test(person) ? [person] : []
  })
}

/**
 * Seals messages to other accounts. Someone surely reads the tags of the pair once they have a landed
 * transfer with this account, once it asked them for funds on chain, or once they asked it. Anyone
 * else gets a first message, which always arrives.
 */
export async function openPosts(session: PostSession, kit: SignerKit) {
  const masterSecret = await session.auth.getSecretKey()
  if (!masterSecret) throw new WalletError("account.locked", "no master secret to post with")
  const messages = new AccountMessages({
    account: kit.account,
    masterSecret,
    node: kit.wallet.node,
    contractService: kit.contractService,
  })
  const asked = (await session.requests.all()).flatMap((r) => {
    const person = r.direction === "outgoing" ? r.payerAddress : r.requesterAddress
    return person ? [person] : []
  })
  const people = new Set([...(await transferPeople(session, { landed: true })), ...asked])
  const history = [...people].map((address) => AztecAddress.fromStringUnsafe(address))
  return {
    to: (address: string, message: RequestMessage) =>
      messages.postFor(
        AztecAddress.fromStringUnsafe(address),
        encodeRequestMessage(message),
        history,
      ),
    ownCopy: (message: RequestMessage) => messages.ownCopy(encodeRequestMessage(message)),
  }
}

/** Sends `posts` in one sponsored tx. */
async function sendPosts(
  session: PostSession,
  kit: SignerKit,
  posts: readonly NoticeboardPost[],
  op: Pick<OperationHandle, "operationId" | "sent">,
): Promise<void> {
  const calls = await noticeboardPostInteractions(kit.wallet, kit.contractService, posts)
  await sendSponsored({ session, ...kit }, calls, op)
}

/** The account `tag` names now, or why it can't be asked for funds. */
async function addressOf(session: Pick<PostSession, "page">, tag: string): Promise<string> {
  const resolved = await resolveTagForCommit(session.page, tag)
  // Still on a retired rollup, so it would not see the request.
  if (resolved.status === "staleRollup")
    throw new WalletError("contact.notUpgraded", undefined, { data: { tag } })
  if (resolved.status !== "resolved")
    throw new WalletError("contact.unregistered", `@${tag}`, { data: { tag } })
  return resolved.l2Address
}

const summaryOf = (session: PostSession, row: StoredRequest) =>
  `${requestAmountLabel({
    atomic: BigInt(row.amountAtomic),
    decimals: row.tokenDecimals,
  })} ${row.direction === "outgoing" ? "from" : "to"} ${payeeName(
    session.contacts?.view.get().records ?? [],
    row.contactTag,
  )}`

export const requestOperationId = (requestId: string) => `request_${requestId}`
export const declineOperationId = (requestId: string) => `request-decline_${requestId}`

/**
 * Saves an outgoing request and sends it to its payer, with a copy for the account's next device. It
 * resolves once the request is saved, and rejects when its payer can't be asked. The send goes on
 * after, as an Operation. Call it again with the saved row to retry one that failed: a row that was
 * cancelled meanwhile sends nothing.
 */
export async function sendRequest(
  session: PostSession,
  row: StoredRequest,
  signal?: AbortSignal,
): Promise<void> {
  const requesterTag = session.identity.get().value?.handle
  if (!requesterTag || !row.tokenAddress || !row.networkId)
    throw new WalletError("wallet.notReady", "no name or token yet")
  const { tokenAddress, networkId } = row
  const address = await addressOf(session, row.contactTag)
  await session.requests.ready
  if (signal?.aborted) throw new WalletError("aborted", "the request's screen closed")
  const operationId = requestOperationId(row.id)
  await beginPublish(
    session,
    { operationId, flow: "request", summary: summaryOf(session, row) },
    async (w) => {
      const { inserted } = await session.requests.addIfAbsent({ ...row, operationId }, w)
      return inserted || (await session.requests.get(row.id, w))?.status === "pending"
    },
  )
  const request = {
    requestId: row.id,
    requesterTag,
    amountAtomic: BigInt(row.amountAtomic),
    tokenAddress,
    networkId,
    ...(row.note && { note: row.note }),
    ...(row.expiresAt !== undefined && { expiresAt: row.expiresAt }),
  }
  void bestEffort(
    "request.undelivered",
    runBegunOperation(session, flowCancelled(session.page.platform), operationId, async (op) => {
      const kit = await signerKitOf(session)
      const posts = await openPosts(session, kit)
      await sendPosts(
        session,
        kit,
        [
          await posts.to(address, { type: "request", request }),
          await posts.ownCopy({ type: "ownCopy", request, to: { tag: row.contactTag, address } }),
        ],
        op,
      )
    }),
  )
}

/**
 * Tells the requester of incoming request `row` that the account won't pay it. It resolves once the
 * send began. `requestDeclines` closes the request once the message lands, so one whose message never
 * did stays open to decline again.
 */
export async function sendDecline(session: PostSession, row: StoredRequest): Promise<void> {
  const operationId = declineOperationId(row.id)
  await beginPublish(
    session,
    { operationId, flow: "request-decline", summary: summaryOf(session, row) },
    async () => true,
  )
  void bestEffort(
    "request.undeclined",
    runBegunOperation(session, flowCancelled(session.page.platform), operationId, async (op) => {
      const kit = await signerKitOf(session)
      const address = row.requesterAddress ?? (await addressOf(session, row.contactTag))
      const posts = await openPosts(session, kit)
      await sendPosts(
        session,
        kit,
        [await posts.to(address, { type: "declined", requestId: row.id }), await fillerPost()],
        op,
      )
    }),
  )
}

/** Closes each incoming request whose decline landed, also one that an earlier page sent. */
export const requestDeclines = ({
  operations,
  requests,
}: Pick<PostSession, "operations" | "requests">): Task =>
  task("requestDeclines", {
    needs: {},
    on: { operations: operations.view },
    every: "once",
    run: async ({ operations: { records } }) => {
      const landed = new Set(
        records.filter((o) => o.state === "settled").map(({ operationId }) => operationId),
      )
      for (const { id, direction, status } of await requests.all())
        if (direction === "incoming" && status === "pending" && landed.has(declineOperationId(id)))
          await requests.decline(id)
    },
  })

/** Where the message about a request stands; undefined once there is nothing to wait for or retry. */
export type RequestPostState = "sending" | "failed" | "declining"

/**
 * Whether a request to a person is on its way, or failed and can be sent again, and whether a decline
 * is on its way. A request whose copy is on chain arrived, whatever its Operation says. An Operation
 * that is gone never sent anything.
 */
export function requestPostState(
  row: Pick<PaymentRequest, "id" | "direction" | "status" | "operationId" | "payerAddress">,
  operations: readonly Pick<OperationRecord, "operationId" | "state">[],
): RequestPostState | undefined {
  if (row.status !== "pending") return undefined
  const stateOf = (id: string) => operations.find((o) => o.operationId === id)?.state
  if (row.direction === "incoming") {
    const decline = stateOf(declineOperationId(row.id))
    return decline === "local" || decline === "sent" ? "declining" : undefined
  }
  if (!row.operationId || row.payerAddress) return undefined
  const state = stateOf(row.operationId)
  if (state === "local") return "sending"
  return state === undefined || state === "failed" ? "failed" : undefined
}
