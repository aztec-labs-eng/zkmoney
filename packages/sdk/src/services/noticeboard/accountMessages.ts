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
import { MAX_RPC_LEN } from "@aztec-labs/stdlib/interfaces/api-limit"
import {
  deriveEcdhSharedSecretPoint,
  type LogResult,
  queryAllPrivateLogsByTags,
} from "@aztec-labs/stdlib/logs"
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

export interface AccountMessage {
  from: AztecAddress
  bytes: Uint8Array
  /** It came under the recipient's address, from an account with no history with them. */
  first: boolean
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

/** The secret of each message in a sequence, by its index. */
type SequenceSecrets = (index: number) => Uint8Array

interface Sequence {
  messages: Uint8Array[]
  /** The index after the last message. */
  next: number
}

/**
 * The messages one account sends and finds. It holds no state, so every read starts from the first
 * message on the chain.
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
    const me = this.deps.account.getAddress()
    const first = await this.firstMessages()
    const senders = new Map(
      [...history, ...first.map(({ from }) => from)].map((from) => [from.toString(), from]),
    )
    senders.delete(me.toString())
    const froms = [...senders.values()]
    const later = await this.readSequences(
      await Promise.all(froms.map((from) => this.pairSecrets(from, me))),
    )
    return [
      ...first,
      ...froms.flatMap((from, i) =>
        later[i]!.messages.map((bytes) => ({ from, bytes, first: false })),
      ),
    ]
  }

  /** `bytes` for the account's own next device. */
  ownCopy(bytes: Uint8Array): Promise<NoticeboardPost> {
    return this.sealNext(this.ownSecretAt, bytes)
  }

  async ownCopies(): Promise<Uint8Array[]> {
    const [copies] = await this.readSequences([this.ownSecretAt])
    return copies!.messages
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

  /** Reads the sequences side by side, so the longest one alone decides how many rounds it takes. */
  private async readSequences(secrets: readonly SequenceSecrets[]): Promise<Sequence[]> {
    const { node, contractService } = this.deps
    const reads = secrets.map((secretAt) => ({ secretAt, messages: [] as Uint8Array[], next: 0 }))
    let open = reads
    for (let start = 0; open.length > 0; start += SEQUENCE_WINDOW) {
      const indexes = Array.from({ length: SEQUENCE_WINDOW }, (_, i) => start + i)
      const round = open.flatMap(({ secretAt }) => indexes.map(secretAt))
      const found = await readMessages(node, contractService, round)
      open = open.filter((read, at) => {
        const own = found.slice(at * SEQUENCE_WINDOW, (at + 1) * SEQUENCE_WINDOW)
        own.forEach((messages, i) => {
          read.messages.push(...messages)
          if (messages.length > 0) read.next = start + i + 1
        })
        return read.next > start
      })
    }
    return reads
  }

  private async firstMessages(): Promise<AccountMessage[]> {
    const { account, node, contractService } = this.deps
    const tag = addressTag(account.getAddress())
    const [payloads] = await payloadsUnder(node, contractService, [tag])
    const opened = await Promise.all(payloads!.map((payload) => openFirstMessage(account, payload)))
    return opened.filter((message) => message !== undefined)
  }
}

/**
 * An answer to request `requestId` from someone with no account. Anyone who holds the id can write
 * one, and everyone with a split's link holds the id of each share, so it proves nothing.
 */
export const answerPost = (requestId: string, bytes: Uint8Array): Promise<NoticeboardPost> =>
  sealMessage(answerSecret(requestId), bytes)

/** The answers to request `requestId`, oldest first. */
export async function readAnswers(
  node: LogReader,
  contractService: ContractClasses,
  requestId: string,
): Promise<Uint8Array[]> {
  const [answers] = await readMessages(node, contractService, [answerSecret(requestId)])
  return answers!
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
): Promise<Uint8Array[][]> {
  const seeds = secrets.map((secret) => linkKeyFromSecret(secret).seed)
  const tags = await Promise.all(
    seeds.map(async (seed) => linkTag(await linkSecret(LinkKind.Request, seed))),
  )
  const payloads = await payloadsUnder(node, contractService, tags)
  return seeds.map((seed, i) =>
    payloads[i]!.flatMap((payload) => openLinkPayload(LinkKind.Request, seed, payload) ?? []),
  )
}

/** The payloads posted under each of `tags`, in as few reads as the node's limit allows. */
async function payloadsUnder(
  node: LogReader,
  contractService: ContractClasses,
  tags: readonly Fr[],
): Promise<Fr[][][]> {
  const siloed = await Promise.all(
    tags.map((tag) => classSiloedTags(contractService, DEFAULT_CONTRACTS.noticeboard, tag)),
  )
  const queries = siloed.flat()
  const logs: LogResult[][] = []
  for (let i = 0; i < queries.length; i += MAX_RPC_LEN) {
    const batch = queries.slice(i, i + MAX_RPC_LEN)
    logs.push(...(await queryAllPrivateLogsByTags(node, { tags: batch })))
  }
  return siloed.map((own) =>
    logs
      .splice(0, own.length)
      .flat()
      .sort(logOrder)
      .map(({ logData }) => logData.slice(1)),
  )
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
): Promise<AccountMessage | undefined> {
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
