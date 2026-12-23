/**
 * What other accounts posted to this one about payment requests, read off the chain into the
 * requests Store: requests and split shares to pay, declines, "I paid another way" reports, and the
 * account's own copies of what it asked for. A pass reads only what is new since the saved
 * position, which commits with the records it covers.
 */
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { WALLET_TOKEN_SYMBOL } from "@obsidion/core/constants"
import { plainText } from "@obsidion/core/text"
import {
  AccountMessages,
  type AccountMessage,
  type ContractClasses,
  type Fr,
  type MessagePositions,
  type ObsidionAccount,
  readAnswers,
} from "@obsidion/sdk"
import {
  decodeRequestMessage,
  type RequestMessage,
} from "../../core/paymentRequest/requestMessages"
import type { RequestInlinePacket } from "../../core/paymentRequest/requestInlineCodec"
import type { Split } from "../../core/split/splitCodec"
import { splitShareRequestId } from "../../core/split/splitKeys"
import { normalizeTag } from "../../utils/normalizeTag"
import { bestEffort, WalletError } from "../errors"
import { task, type Task } from "../runtime/runtime"
import type { Service } from "../runtime/service"
import { readSplit } from "../splits/splits"
import type { Database } from "../store/database"
import { decodeRecord, encodeRecord } from "../store/persistentStore"
import type { PaymentRequest, Requests, StoredRequest } from "./requests"

export const REQUEST_SCAN_MS = 60_000
/** The wait before the next pass when this one left something unread. */
const CATCH_UP_MS = 1_000

/** Limits on one pass: split shares whose payer is looked up, and requests whose reports are read. */
const MAX_PAYER_LOOKUPS = 10
// ponytail: only the newest 100 open requests are read for reports. Take turns if wallets hold more.
const MAX_REPORT_READS = 100
/** Declines that wait for their request, such as a split's on a new device, before the oldest goes. */
const MAX_HELD_DECLINES = 50

const POSITION_KEY = "acct/requestScan"

interface Decline {
  requestId: string
  from: string
  /** When it was posted, in ms since 1970. Absent on one an older build saved. */
  at?: number
}

interface ScanPosition {
  /** The account's own copies read so far. */
  ownNext: number
  messages: MessagePositions
  /** The account each tagged split share went to, by its request, or null for a tag with none. */
  splitPayers: Readonly<Record<string, string | null>>
  declines: readonly Decline[]
}

const START: ScanPosition = { ownNext: 0, messages: { next: {} }, splitPayers: {}, declines: [] }

export interface RequestScanDeps {
  wallet: Service<{ node: AztecNode; networkId: string }>
  account: Service<Pick<ObsidionAccount, "getAddress" | "getEncryptionSecret">>
  contractService: Service<ContractClasses>
  token: Service<{ metadata: { address: string; symbol: string; decimals: number } }>
  db: Database
  requests: Requests
  secretKey(): Promise<Fr | null | undefined>
  /** The account's own tag; none while it has no name, and then nobody can ask it for funds. */
  tag(): string | undefined
  /** Every account this one has a transfer with. */
  counterparties(): Promise<readonly string[]>
  /** The account that holds `tag`, off a fresh read, or null. Throws when the Registry is out of reach. */
  addressOf(tag: string): Promise<string | null>
  /** Whether the user takes requests from `tag`. */
  admits(tag: string): Promise<boolean>
  now(): number
}

/**
 * How far the saved scan read the messages to the account, for a check that runs without this page.
 * None before the first pass.
 */
export async function scannedMessages(
  db: Pick<Database, "get">,
): Promise<MessagePositions | undefined> {
  const saved = await db.get(POSITION_KEY)
  return saved === undefined ? undefined : (decodeRecord(saved) as ScanPosition).messages
}

/** The requests whose payer can still report paying another way, as `readAnswers` finds it. */
export const awaitingReport = (requests: readonly PaymentRequest[]): PaymentRequest[] =>
  requests
    .filter(
      (r) => r.direction === "outgoing" && r.status === "pending" && !r.unlisted && !r.claimedPaid,
    )
    .slice(-MAX_REPORT_READS)

type Received = { from: AztecAddress; at: number; message: RequestMessage }

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/**
 * Reads the account's messages when the wallet opens and then every minute while it shows, sooner
 * while a pass leaves some unread. A pass that cannot reach the node or the Registry saves nothing
 * and runs again.
 */
export function requestScan(deps: RequestScanDeps): Task {
  const { wallet, account, contractService, token } = deps
  return task("requestScan", {
    needs: { wallet, account, contractService, token },
    after: { firstBalance: true, historyAtHead: true },
    every: REQUEST_SCAN_MS,
    backoff: { baseMs: 5_000, maxMs: REQUEST_SCAN_MS },
    run: async ({ signal, ...ready }) => {
      const more = await scanRequests(deps, ready, signal)
      return more ? { nextMs: CATCH_UP_MS } : undefined
    },
  })
}

type Ready = {
  wallet: { node: AztecNode; networkId: string }
  account: Pick<ObsidionAccount, "getAddress" | "getEncryptionSecret">
  contractService: ContractClasses
  token: { metadata: { address: string; symbol: string; decimals: number } }
}

/** One pass; whether it left something unread. */
export async function scanRequests(
  deps: RequestScanDeps,
  { wallet, account, contractService, token: { metadata: token } }: Ready,
  signal: AbortSignal,
): Promise<boolean> {
  const { db, requests } = deps
  const me = deps.tag()
  if (!me) return false
  const masterSecret = await deps.secretKey()
  if (!masterSecret) throw new WalletError("account.locked", "no master secret to read requests")
  const { node, networkId } = wallet
  const messages = new AccountMessages({ account, masterSecret, node, contractService })
  await requests.ready
  const saved = await db.get(POSITION_KEY)
  const position = saved === undefined ? START : (decodeRecord(saved) as ScanPosition)
  const held = new Map((await requests.all()).map((row) => [row.id, row] as const))

  /** Whether a request is in this wallet's own token, the only one it can pay or be paid in. */
  const payable = (r: Pick<RequestInlinePacket, "networkId" | "tokenAddress">) =>
    same(r.networkId, networkId) && !!r.tokenAddress && same(r.tokenAddress, token.address)

  const own = await messages.ownCopiesAfter(position.ownNext)
  const copies = own.messages.flatMap(({ bytes, at }) => {
    const message = decodeRequestMessage(bytes)
    return message?.type === "ownCopy" && payable(message.request)
      ? [{ ...message, row: sentRow(message, token, networkId, at) }]
      : []
  })
  const known = new Map<string, Pick<StoredRequest, "direction" | "contactTag" | "status">>([
    ...copies.map(({ row }) => [row.id, row] as const),
    ...[...held].map(
      ([id, row]) =>
        [
          id,
          { ...row, status: row.status === "fulfilled" ? "paid" : row.status } as const,
        ] as const,
    ),
  ])

  const lookups = new Map<string, Promise<string | null>>()
  const addressOf = (tag: string) => {
    const lookup = lookups.get(tag) ?? deps.addressOf(tag)
    lookups.set(tag, lookup)
    return lookup
  }
  /** Whether `tag` is the name of the account that sent a message. */
  const holds = async (tag: string, from: string) => {
    const address = await addressOf(tag)
    return !!address && same(address, from)
  }

  // Whatever became of the share, its payer writes under the pair's tags from then on.
  const newShares = [...held.values()].filter(
    (r) => r.split && r.contactTag && position.splitPayers[r.id] === undefined,
  )
  const splitPayers = { ...position.splitPayers }
  for (const { id, contactTag } of newShares.slice(0, MAX_PAYER_LOOKUPS))
    splitPayers[id] = await addressOf(contactTag)

  const people = new Set([
    ...(await deps.counterparties()),
    ...copies.map(({ to }) => to.address),
    ...Object.values(splitPayers).flatMap((address) => (address ? [address] : [])),
  ])
  const senders: AztecAddress[] = []
  for (const person of people) {
    const address = AztecAddress.fromStringUnsafe(person)
    // A transfer can go to an address with no key behind it, such as a link's escrow.
    if (await address.isValid()) senders.push(address)
  }
  const read = await messages.receivedAfter(senders, position.messages)
  const received = read.messages.flatMap(({ from, at, bytes }: AccountMessage): Received[] => {
    const message = decodeRequestMessage(bytes)
    return message ? [{ from, at, message }] : []
  })

  const now = deps.now()
  const asked: StoredRequest[] = []
  // ponytail: one Registry read per name and one split read per share, one after another. Only the
  // messages one pass reads bound them. Batch both before real use.
  for (const { from, at, message } of received) {
    if (signal.aborted) throw new WalletError("aborted", "request scan abandoned")
    const sender = from.toString()
    const row =
      message.type === "request"
        ? payable(message.request)
          ? receivedRow(message.request, token, networkId, sender, Math.min(at, now))
          : undefined
        : message.type === "splitShare" &&
          !known.has(splitShareRequestId(message.splitSeed, message.share))
        ? await shareRow(node, contractService, message, me, sender, networkId, Math.min(at, now))
        : undefined
    if (!row || known.has(row.id)) continue
    if (!row.tokenAddress || !same(row.tokenAddress, token.address)) continue
    const admitted = await bestEffort("contact.unavailable", deps.admits(row.contactTag))
    if (admitted === false || !(await holds(row.contactTag, sender))) continue
    asked.push(row)
  }

  // A decline takes effect at once, so it counts only from the account that holds the row's tag.
  const declined: Decline[] = []
  const waiting: Decline[] = []
  const answers = received.flatMap(({ from, at, message }): Decline[] =>
    message.type === "declined"
      ? [{ requestId: message.requestId, from: from.toString(), at: Math.min(at, now) }]
      : [],
  )
  for (const decline of [...position.declines, ...answers]) {
    const row = known.get(decline.requestId)
    if (!row) waiting.push(decline)
    else if (
      row.direction === "outgoing" &&
      row.status === "pending" &&
      row.contactTag &&
      (await holds(row.contactTag, decline.from))
    )
      declined.push(decline)
  }
  const waitingOnce = [...new Map(waiting.map((d) => [`${d.requestId}:${d.from}`, d])).values()]

  const open = awaitingReport([...held.values()])
  const reports = open.length
    ? await readAnswers(
        node,
        contractService,
        open.map(({ id }) => id),
      )
    : []

  await db.write(async (w) => {
    for (const { row, to } of copies) {
      const { inserted } = await requests.addIfAbsent(row, w)
      if (!inserted) await requests.posted(row.id, to.address, w)
    }
    await requests.addIncoming(asked, w)
    for (const { requestId, at } of declined) await requests.decline(requestId, at, w)
    for (const [i, { id }] of open.entries())
      for (const { bytes, at } of reports[i] ?? []) {
        const message = decodeRequestMessage(bytes)
        if (message?.type === "paidAnotherWay")
          await requests.claimPaidAnotherWay(id, message.method, Math.min(at, now), w)
      }
    const next: ScanPosition = {
      ownNext: own.next,
      messages: read.positions,
      splitPayers,
      declines: waitingOnce.slice(-MAX_HELD_DECLINES),
    }
    w.put(POSITION_KEY, encodeRecord(next))
  })
  return own.more || read.more || newShares.length > MAX_PAYER_LOOKUPS
}

type OwnToken = { symbol: string; decimals: number }

/** The fields a request's row takes from its packet, on either side of it. */
const packetRow = (request: Omit<RequestInlinePacket, "requesterTag">, token: OwnToken) => ({
  id: request.requestId,
  asset: token.symbol || WALLET_TOKEN_SYMBOL,
  status: "pending" as const,
  kind: "contact" as const,
  tokenAddress: request.tokenAddress,
  amountAtomic: request.amountAtomic.toString(),
  tokenDecimals: token.decimals,
  ...(request.note && { note: plainText(request.note) }),
  ...(request.expiresAt !== undefined && { expiresAt: request.expiresAt }),
})

const sentRow = (
  { request, to }: Extract<RequestMessage, { type: "ownCopy" }>,
  token: OwnToken,
  networkId: string,
  at: number,
): StoredRequest => ({
  ...packetRow(request, token),
  direction: "outgoing",
  contactTag: to.tag,
  payerAddress: to.address,
  createdAt: at,
  networkId,
})

function receivedRow(
  request: RequestInlinePacket,
  token: OwnToken,
  networkId: string,
  sender: string,
  at: number,
): StoredRequest | undefined {
  const contactTag = normalizeTag(request.requesterTag)
  if (!contactTag) return undefined
  return {
    ...packetRow(request, token),
    direction: "incoming",
    contactTag,
    requesterAddress: sender,
    createdAt: at,
    networkId,
  }
}

/** The request for a tagged share, when the split's record says it is this account's and still owed. */
async function shareRow(
  node: AztecNode,
  contractService: ContractClasses,
  { splitSeed, share: index }: Extract<RequestMessage, { type: "splitShare" }>,
  me: string,
  sender: string,
  networkId: string,
  at: number,
): Promise<StoredRequest | undefined> {
  const split = await splitOf(node, contractService, splitSeed)
  const share = split?.shares[index]
  if (!split || !share || split.cancelled || share.state !== "owed") return undefined
  if (!("tag" in share.payer) || normalizeTag(share.payer.tag) !== normalizeTag(me))
    return undefined
  const { tag, address } = split.requester
  const contactTag = normalizeTag(tag)
  if (!contactTag || (address && !same(address, sender))) return undefined
  return {
    id: splitShareRequestId(splitSeed, index),
    contactTag,
    asset: split.token.symbol,
    direction: "incoming",
    status: "pending",
    createdAt: at,
    kind: "contact",
    tokenAddress: split.token.address,
    amountAtomic: share.amountAtomic.toString(),
    tokenDecimals: split.token.decimals,
    ...(split.note && { note: plainText(split.note) }),
    networkId,
    requesterAddress: sender,
    splitShare: true,
  }
}

/** The split under `seed`. Anyone can post a record that is not one, which reads as none. */
async function splitOf(
  node: AztecNode,
  contractService: ContractClasses,
  seed: Uint8Array,
): Promise<Split | null> {
  try {
    return await readSplit(node, contractService, seed)
  } catch (e) {
    if (e instanceof WalletError && e.code === "split.invalid") return null
    throw e
  }
}
