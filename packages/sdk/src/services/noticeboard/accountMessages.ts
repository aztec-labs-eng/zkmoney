// Private messages between accounts, as posts on the Noticeboard, such as payment requests and the
// answers to them. The bytes' meaning is the caller's.
//
// Two accounts share a secret that each computes from its own key and the other's address. Their
// messages go under tags of that secret, a direction and a counter. An account that has no history
// with the recipient sends its first message under a tag of the recipient's address instead, and
// the message says who sent it. Someone with no account answers a request under a tag of its id.
//
// Every post looks the same on chain, whatever it holds: see `sealMessage` and `oneTimeKey`.

import { Buffer } from "buffer"
import { gcm } from "@noble/ciphers/aes"
import { sha256 } from "@noble/hashes/sha2"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { generatePublicKey } from "@aztec-labs/aztec.js/keys"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { PRIVATE_LOG_CIPHERTEXT_LEN } from "@aztec-labs/constants"
import { GrumpkinScalar, Point } from "@aztec-labs/foundation/curves/grumpkin"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { BlockNumber } from "@aztec-labs/foundation/branded-types"
import { MAX_LOGS_PER_TAG, MAX_RPC_LEN } from "@aztec-labs/stdlib/interfaces/api-limit"
import { deriveEcdhSharedSecretPoint, LogCursor, type LogResult } from "@aztec-labs/stdlib/logs"
import { DEFAULT_CONTRACTS } from "@obsidion/contracts"
import { WalletError } from "@obsidion/core/errors"
import type { ObsidionAccount } from "../../obsidion/alpha/account/ObsidionAccount.js"
import type { ContractClasses } from "../helpers/contractClasses.js"
import {
  linkKeyFromSecret,
  LinkKind,
  linkSecret,
  linkTag,
  MAX_LINK_PAYLOAD_BYTES,
  openLinkPayload,
  sealLinkPayload,
} from "../paylink/link/linkLocator.js"
import { classSiloedTags } from "./classSiloedTags.js"
import { logOrder } from "./logOrder.js"
import type { NoticeboardPost } from "./noticeboard.js"

export const MAX_ACCOUNT_MESSAGE_BYTES = MAX_LINK_PAYLOAD_BYTES

type LogReader = Pick<AztecNode, "getPrivateLogsByTags">
type MessageAccount = Pick<ObsidionAccount, "getAddress" | "getEncryptionSecret">

/** A message as the chain holds it. `at` is its block's time, in epoch ms. */
export interface PostedMessage {
  bytes: Uint8Array
  at: number
}

export interface AccountMessage extends PostedMessage {
  from: AztecAddress
  /** It came under the recipient's address, from an account with no history with them. */
  first: boolean
}

/** Where a read of the first messages stopped: at a log, with `more` when others follow it. */
export interface FirstMessagePosition {
  block: number
  tx: number
  log: number
  more: boolean
}

/** Where a reader of the messages to an account got to, as plain JSON for the caller to save. */
export interface MessagePositions {
  first?: FirstMessagePosition
  /** The index after the last message read from each sender, by address. Every one is read again. */
  next: Readonly<Record<string, number>>
  /** How many of the senders this round of reads has covered. */
  turn?: number
}

export interface AccountMessagesDeps {
  account: MessageAccount
  /** Keys the copies the account keeps for its next device. */
  masterSecret: Fr
  node: LogReader
  contractService: ContractClasses
}

const hash = (label: string, ...parts: Uint8Array[]): Uint8Array =>
  sha256(Buffer.concat([Buffer.from(`zk.money message:${label}`), ...parts]))

const indexBytes = (index: number) => new Fr(index).toBuffer()

/**
 * How many indexes of a sequence a read takes at a time. A reorg can drop one message and keep the
 * next, so a sequence ends only where this many in a row are empty.
 */
const SEQUENCE_WINDOW = 4

/** A read that resumes goes back this many blocks for first messages, which a reorg can move. */
const FIRST_MESSAGE_REORG_MARGIN = 64

/** What one bounded read takes: senders, rounds of each sequence, and pages of first messages. */
const READ_LIMITS = { senders: 200, rounds: 4, firstPages: 5 }
const NO_LIMITS = { senders: Infinity, rounds: Infinity, firstPages: Infinity }

/** The secret of each message in a sequence, by its index. */
type SequenceSecrets = (index: number) => Uint8Array

interface Sequence {
  messages: PostedMessage[]
  /** The index after the last message. */
  next: number
  /** The read stopped at its limit, before the sequence's end. */
  more: boolean
}

/**
 * The messages one account sends and finds. It holds no state: a read starts from the first message
 * on the chain, or from the positions that an earlier read returned.
 */
export class AccountMessages {
  constructor(private readonly deps: AccountMessagesDeps) {}

  /**
   * `bytes` sealed for `to`, for the caller to send. `history` is everyone who surely reads the
   * pair's tags. Leave out anyone in doubt: a first message always arrives.
   */
  async postFor(
    to: AztecAddress,
    bytes: Uint8Array,
    history: readonly AztecAddress[],
  ): Promise<NoticeboardPost> {
    if (!history.some((known) => known.equals(to))) {
      return sealFirstMessage(this.deps.account, to, bytes)
    }
    return this.sealNext(await this.pairSecrets(this.deps.account.getAddress(), to), bytes)
  }

  /** Every message to the account, from a stranger or from anyone in `history`, which may be too wide. */
  async received(history: readonly AztecAddress[]): Promise<AccountMessage[]> {
    return (await this.read(history, { next: {} }, NO_LIMITS)).messages
  }

  /**
   * The messages after `positions`, within a fixed budget of node calls, and the positions to save
   * once they are handled. It reads from everyone in `history` and everyone read before, some at a
   * time. `more` when the budget ran out first. The last message of each sender comes back every
   * time, because a reorg can put another in its place.
   */
  receivedAfter(history: readonly AztecAddress[], positions: MessagePositions) {
    return this.read(history, positions, READ_LIMITS)
  }

  /** `bytes` for the account's own next device. */
  ownCopy(bytes: Uint8Array): Promise<NoticeboardPost> {
    return this.sealNext(this.ownSecretAt, bytes)
  }

  async ownCopies(): Promise<Uint8Array[]> {
    const [copies] = await this.readSequences([this.ownSecretAt])
    return copies!.messages.map(({ bytes }) => bytes)
  }

  /** The own copies from index `next` on, bounded as `receivedAfter` is. */
  async ownCopiesAfter(next: number): Promise<Sequence> {
    const [copies] = await this.readSequences([this.ownSecretAt], [next], READ_LIMITS.rounds)
    return copies!
  }

  private readonly ownSecretAt: SequenceSecrets = (index) =>
    hash("own copy", this.deps.masterSecret.toBuffer(), indexBytes(index))

  /** The secrets of the messages `from` sends `to`, in order. The account is one of the two. */
  private async pairSecrets(from: AztecAddress, to: AztecAddress): Promise<SequenceSecrets> {
    const { account } = this.deps
    const shared = await agreeWithAccount(account, account.getAddress().equals(from) ? to : from)
    return (index) => hash("pair", shared, from.toBuffer(), to.toBuffer(), indexBytes(index))
  }

  private async sealNext(secretAt: SequenceSecrets, bytes: Uint8Array): Promise<NoticeboardPost> {
    const [sequence] = await this.readSequences([secretAt])
    return sealMessage(secretAt(sequence!.next), bytes)
  }

  private async read(
    history: readonly AztecAddress[],
    positions: MessagePositions,
    limits: typeof READ_LIMITS,
  ): Promise<{ messages: AccountMessage[]; positions: MessagePositions; more: boolean }> {
    const me = this.deps.account.getAddress()
    const first = await this.firstMessages(positions.first, limits.firstPages)
    // In the order they were first read in, so that a turn covers each one once.
    const senders = new Map(
      [
        ...Object.keys(positions.next).map((from) => AztecAddress.fromStringUnsafe(from)),
        ...history,
        ...first.messages.map(({ from }) => from),
      ].map((from) => [from.toString(), from]),
    )
    senders.delete(me.toString())
    const turn = positions.turn ?? 0
    const froms = [...senders.values()].slice(turn, turn + limits.senders)
    const covered = turn + froms.length < senders.size ? turn + froms.length : 0
    const later = await this.readSequences(
      await Promise.all(froms.map((from) => this.pairSecrets(from, me))),
      froms.map((from) => positions.next[from.toString()] ?? 0),
      limits.rounds,
    )
    return {
      messages: [
        ...first.messages,
        ...froms.flatMap((from, i) =>
          later[i]!.messages.map((message) => ({ from, ...message, first: false })),
        ),
      ],
      positions: {
        ...(first.position && { first: first.position }),
        ...(covered > 0 && { turn: covered }),
        next: {
          ...Object.fromEntries([...senders.keys()].map((from) => [from, 0])),
          ...positions.next,
          ...Object.fromEntries(froms.map((from, i) => [from.toString(), later[i]!.next])),
        },
      },
      more: covered > 0 || !!first.position?.more || later.some(({ more }) => more),
    }
  }

  /** Reads the sequences side by side, so the longest one alone decides how many rounds it takes. */
  private async readSequences(
    secrets: readonly SequenceSecrets[],
    known: readonly number[] = [],
    rounds = Infinity,
  ): Promise<Sequence[]> {
    const { node, contractService } = this.deps
    const reads = secrets.map((secretAt, i) => {
      const next = known[i] ?? 0
      // From the last known message on: after a reorg, another one can stand in its place.
      return { secretAt, start: Math.max(0, next - 1), messages: [] as PostedMessage[], next }
    })
    let open = reads
    for (let round = 0; open.length > 0 && round < rounds; round++) {
      const found = await readMessages(
        node,
        contractService,
        open.flatMap(({ secretAt, start }) =>
          Array.from({ length: SEQUENCE_WINDOW }, (_, i) => secretAt(start + i)),
        ),
      )
      open = open.filter((read, at) => {
        const before = read.next
        const own = found.slice(at * SEQUENCE_WINDOW, (at + 1) * SEQUENCE_WINDOW)
        own.forEach((messages, i) => {
          read.messages.push(...messages)
          if (messages.length > 0) read.next = Math.max(read.next, read.start + i + 1)
        })
        read.start += SEQUENCE_WINDOW
        return read.next > before
      })
    }
    return reads.map((read) => ({
      messages: read.messages,
      next: read.next,
      more: open.includes(read),
    }))
  }

  /** At most `pages` pages of what stands under the account's address, from `position` on. */
  private async firstMessages(
    position: FirstMessagePosition | undefined,
    pages: number,
  ): Promise<{ messages: AccountMessage[]; position: FirstMessagePosition | undefined }> {
    const { account, node, contractService } = this.deps
    const tags = await classSiloedTags(
      contractService,
      DEFAULT_CONTRACTS.noticeboard,
      addressTag(account.getAddress()),
    )
    let after = position?.more
      ? new LogCursor(BlockNumber(position.block), position.tx, position.log)
      : undefined
    const fromBlock =
      position && !position.more
        ? BlockNumber(Math.max(1, position.block - FIRST_MESSAGE_REORG_MARGIN))
        : undefined
    let end = position
    const logs: LogResult[] = []
    for (let page = 0; page < pages && (page === 0 || end?.more); page++) {
      const found = await node.getPrivateLogsByTags({
        tags: tags.map((tag) => (after ? { tag, afterLog: after } : tag)),
        ...(fromBlock !== undefined && { fromBlock }),
      })
      logs.push(...found.flat())
      const full = found.filter((own) => own.length >= MAX_LOGS_PER_TAG)
      const more = full.length > 0
      const lasts = (more ? full : found).flatMap((own) => own.at(-1) ?? []).sort(logOrder)
      // Every tag resumes from one place, so that is the earliest log a full page ended at.
      const last = more ? lasts[0] : lasts.at(-1)
      if (last) {
        after = LogCursor.fromLog(last)
        end = {
          block: Number(last.blockNumber),
          tx: last.txIndexWithinBlock,
          log: last.logIndexWithinTx,
          more,
        }
      } else if (end) end = { ...end, more: false }
    }
    const opened = await Promise.all(
      logs.sort(logOrder).map(async (log) => {
        const message = await openFirstMessage(account, log.logData.slice(1))
        return message && { ...message, at: postedAt(log) }
      }),
    )
    return { messages: opened.filter((message) => message !== undefined), position: end }
  }
}

const postedAt = (log: LogResult) => Number(log.blockTimestamp) * 1000

/**
 * An answer to request `requestId` from someone with no account. Anyone who holds the id can write
 * one, and everyone with a split's link holds the id of each share, so it proves nothing.
 */
export const answerPost = (requestId: string, bytes: Uint8Array): Promise<NoticeboardPost> =>
  sealMessage(answerSecret(requestId), bytes)

/**
 * The answers to each of `requestIds`, oldest first. A request's link can be anyone's, so a read
 * takes only the first page of what stands under each id.
 */
export function readAnswers(
  node: LogReader,
  contractService: ContractClasses,
  requestIds: readonly string[],
): Promise<PostedMessage[][]> {
  return readMessages(node, contractService, requestIds.map(answerSecret))
}

const answerSecret = (requestId: string) => hash("answer", Fr.fromHexString(requestId).toBuffer())

/**
 * The secret key of the undeployed account that a voucher for request `requestId` is given to. A
 * payer with no zk.money account derives it from the link, and answers from it.
 */
export const requestPayerSecret = (requestId: string): Fr =>
  Fr.fromBufferReduce(Buffer.from(hash("payer", Fr.fromHexString(requestId).toBuffer())))

/** A post nobody can open, which hides how many real ones a transaction carries. */
export const fillerPost = (): Promise<NoticeboardPost> =>
  sealMessage(crypto.getRandomValues(new Uint8Array(32)), new Uint8Array())

// ---- Messages under a secret both sides hold, sealed as a short link's payload is ----

/**
 * A first message opens with a point's x, and half of all fields are none. Sealing again until the
 * payload opens with one too, two tries on average, leaves nothing to tell the two apart by.
 */
async function sealMessage(secret: Uint8Array, bytes: Uint8Array): Promise<NoticeboardPost> {
  const key = linkKeyFromSecret(secret)
  const tag = await linkTag(await linkSecret(LinkKind.Request, key.seed))
  for (;;) {
    const payload = sealLinkPayload(LinkKind.Request, key, bytes)
    if (await pointAt(payload[0]!)) return { tag, payload }
  }
}

/** The point at `x`, or undefined when the curve has none. */
const pointAt = (x: Fr): Promise<Point | undefined> =>
  Point.fromXAndSign(x, true).catch(() => undefined)

/** The messages sealed under each of `secrets`, oldest first. */
async function readMessages(
  node: LogReader,
  contractService: ContractClasses,
  secrets: readonly Uint8Array[],
): Promise<PostedMessage[][]> {
  const seeds = secrets.map((secret) => linkKeyFromSecret(secret).seed)
  const tags = await Promise.all(
    seeds.map(async (seed) => linkTag(await linkSecret(LinkKind.Request, seed))),
  )
  const logs = await logsUnder(node, contractService, tags)
  return seeds.map((seed, i) =>
    logs[i]!.flatMap((log) => {
      const bytes = openLinkPayload(LinkKind.Request, seed, log.logData.slice(1))
      return bytes ? [{ bytes, at: postedAt(log) }] : []
    }),
  )
}

/** The first page of logs under each of `tags`, in as few reads as the node's limit allows. */
async function logsUnder(
  node: LogReader,
  contractService: ContractClasses,
  tags: readonly Fr[],
): Promise<LogResult[][]> {
  const siloed = await Promise.all(
    tags.map((tag) => classSiloedTags(contractService, DEFAULT_CONTRACTS.noticeboard, tag)),
  )
  const queries = siloed.flat()
  const logs: LogResult[][] = []
  for (let i = 0; i < queries.length; i += MAX_RPC_LEN) {
    const batch = queries.slice(i, i + MAX_RPC_LEN)
    logs.push(...(await node.getPrivateLogsByTags({ tags: batch })))
  }
  return siloed.map((own) => logs.splice(0, own.length).flat().sort(logOrder))
}

// ---- First messages. This cipher needs a security review before it ships. ----

/** Anyone who knows `address` can compute its tag, so posts under it can be counted, not read. */
const addressTag = (address: AztecAddress): Fr =>
  Fr.fromBufferReduce(Buffer.from(hash("first", address.toBuffer())))

/** Both sides get the same x, each from its own key and the other's point. */
const agree = async (mine: GrumpkinScalar, theirs: Point) =>
  (await deriveEcdhSharedSecretPoint(mine, theirs)).x.toBuffer()

const agreeWithAccount = async (me: MessageAccount, them: AztecAddress) =>
  agree(await me.getEncryptionSecret(), await them.toAddressPoint())

// The payload is the one-time public key's x, then 31 bytes a field of
// encrypted sender ‖ encrypted (length ‖ message ‖ zero padding).
const CHUNK_BYTES = 31
const MAC_BYTES = 16
const LENGTH_BYTES = 2
const SENDER_BYTES = 32 + MAC_BYTES
const BODY_BYTES = (PRIVATE_LOG_CIPHERTEXT_LEN - 1) * CHUNK_BYTES - SENDER_BYTES - MAC_BYTES

/**
 * A key whose public x fits in 31 bytes, as every field of a sealed payload does. About one key in
 * 48 does.
 */
async function oneTimeKey(): Promise<{ secret: GrumpkinScalar; x: Fr }> {
  for (;;) {
    const secret = GrumpkinScalar.random()
    const { x } = await generatePublicKey(secret)
    if (x.toBuffer()[0] === 0) return { secret, x }
  }
}

/** The nonce is constant because every key encrypts one message. */
const cipher = (key: Uint8Array) => gcm(key, new Uint8Array(12))

async function sealFirstMessage(
  from: MessageAccount,
  to: AztecAddress,
  bytes: Uint8Array,
): Promise<NoticeboardPost> {
  if (bytes.length > MAX_ACCOUNT_MESSAGE_BYTES) {
    throw new WalletError(
      "invariant",
      `an account message holds at most ${MAX_ACCOUNT_MESSAGE_BYTES} bytes`,
    )
  }
  const { secret, x } = await oneTimeKey()
  const oneTime = await agree(secret, await to.toAddressPoint())
  // Only the two accounts can compute this secret, so a body that opens proves who sent it.
  const pair = await agreeWithAccount(from, to)
  const body = Buffer.alloc(BODY_BYTES)
  body.writeUInt16BE(bytes.length)
  body.set(bytes, LENGTH_BYTES)
  const sealed = Buffer.concat([
    cipher(hash("first sender", oneTime)).encrypt(from.getAddress().toBuffer()),
    cipher(hash("first body", oneTime, pair)).encrypt(body),
  ])
  const fields = Array.from({ length: PRIVATE_LOG_CIPHERTEXT_LEN - 1 }, (_, i) => {
    const chunk = sealed.subarray(i * CHUNK_BYTES, (i + 1) * CHUNK_BYTES)
    return Fr.fromBuffer(Buffer.concat([Buffer.alloc(1), chunk]))
  })
  return { tag: addressTag(to), payload: [x, ...fields] }
}

/** The sender and bytes of a first message to `me`, or undefined for anything else under its tag. */
async function openFirstMessage(
  me: MessageAccount,
  payload: readonly Fr[],
): Promise<Omit<AccountMessage, "at"> | undefined> {
  const [oneTimeX, ...fields] = payload.slice(0, PRIVATE_LOG_CIPHERTEXT_LEN)
  if (!oneTimeX || fields.length !== PRIVATE_LOG_CIPHERTEXT_LEN - 1) return undefined
  const sealed = Buffer.concat(fields.map((field) => field.toBuffer().subarray(1)))
  try {
    // Either y of the one-time point gives the same shared x.
    const oneTimePoint = await Point.fromXAndSign(oneTimeX, true)
    const oneTime = await agree(await me.getEncryptionSecret(), oneTimePoint)
    const sender = cipher(hash("first sender", oneTime)).decrypt(sealed.subarray(0, SENDER_BYTES))
    const from = AztecAddress.fromBuffer(Buffer.from(sender))
    const pair = await agreeWithAccount(me, from)
    const key = hash("first body", oneTime, pair)
    const body = Buffer.from(cipher(key).decrypt(sealed.subarray(SENDER_BYTES)))
    const length = body.readUInt16BE()
    if (length > MAX_ACCOUNT_MESSAGE_BYTES) return undefined
    return { from, bytes: body.subarray(LENGTH_BYTES, LENGTH_BYTES + length), first: true }
  } catch {
    // Anyone can post under the tag, so what does not open is not for this account.
    return undefined
  }
}
