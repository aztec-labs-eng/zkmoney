// Private messages between accounts, as posts on the Noticeboard, such as payment requests and the
// answers to them. The bytes' meaning is the caller's.
//
// Two accounts share a secret that each computes from its own key and the other's address. Their
// messages go under tags of that secret, a direction and a counter. An account that has no history
// with the recipient sends its first message under a tag of the recipient's address instead, and
// the message says who sent it. Answers go under a tag of the request's id.

import { Buffer } from "buffer"
import { gcm } from "@noble/ciphers/aes"
import { sha256 } from "@noble/hashes/sha2"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { generatePublicKey } from "@aztec-labs/aztec.js/keys"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { PRIVATE_LOG_CIPHERTEXT_LEN } from "@aztec-labs/constants"
import { GrumpkinScalar, Point } from "@aztec-labs/foundation/curves/grumpkin"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { deriveEcdhSharedSecretPoint, queryAllPrivateLogsByTags } from "@aztec-labs/stdlib/logs"
import { DEFAULT_CONTRACTS } from "@obsidion/contracts"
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

/** The messages one account sends and finds. It holds no state: every read is of the chain. */
export class AccountMessages {
  constructor(private readonly deps: AccountMessagesDeps) {}

  /** `bytes` for `to`. `history` is everyone with a transfer or a message between them and the account. */
  async post(
    to: AztecAddress,
    bytes: Uint8Array,
    history: readonly AztecAddress[],
  ): Promise<NoticeboardPost> {
    if (!history.some((known) => known.equals(to))) {
      const writers = await this.firstMessages()
      if (!writers.some(({ from }) => from.equals(to))) {
        return sealFirstMessage(this.deps.account, to, bytes)
      }
    }
    const secretAt = await this.pairSecrets(this.deps.account.getAddress(), to)
    return sealMessage(secretAt((await this.readSequence(secretAt)).next), bytes)
  }

  /** Every message to the account, from a stranger or from anyone in `history`. */
  async received(history: readonly AztecAddress[]): Promise<AccountMessage[]> {
    const me = this.deps.account.getAddress()
    const first = await this.firstMessages()
    const senders = new Map(
      [...history, ...first.map(({ from }) => from)].map((from) => [from.toString(), from]),
    )
    senders.delete(me.toString())
    // One read a sender. Batch the tags of several into a read once histories make this slow.
    const later = await Promise.all(
      [...senders.values()].map(async (from) => {
        const { messages } = await this.readSequence(await this.pairSecrets(from, me))
        return messages.map((bytes) => ({ from, bytes, first: false }))
      }),
    )
    return [...first, ...later.flat()]
  }

  /** `bytes` for the account's own next device. */
  async ownCopy(bytes: Uint8Array): Promise<NoticeboardPost> {
    const { next } = await this.readSequence(this.ownSecretAt)
    return sealMessage(this.ownSecretAt(next), bytes)
  }

  async ownCopies(): Promise<Uint8Array[]> {
    return (await this.readSequence(this.ownSecretAt)).messages
  }

  private readonly ownSecretAt = (index: number): Uint8Array =>
    hash("own copy", this.deps.masterSecret.toBuffer(), indexBytes(index))

  /** The secrets of the messages `from` sends `to`, in order. The account is one of the two. */
  private async pairSecrets(
    from: AztecAddress,
    to: AztecAddress,
  ): Promise<(index: number) => Uint8Array> {
    const { account } = this.deps
    const shared = await agreeWithAccount(account, account.getAddress().equals(from) ? to : from)
    return (index) => hash("pair", shared, from.toBuffer(), to.toBuffer(), indexBytes(index))
  }

  /** The messages under `secretAt(0)`, `secretAt(1)` and so on, and the first index with none. */
  private async readSequence(
    secretAt: (index: number) => Uint8Array,
  ): Promise<{ messages: Uint8Array[]; next: number }> {
    const { node, contractService } = this.deps
    const messages: Uint8Array[] = []
    for (let next = 0; ; next++) {
      const found = await readMessages(node, contractService, secretAt(next))
      if (found.length === 0) return { messages, next }
      messages.push(...found)
    }
  }

  private async firstMessages(): Promise<AccountMessage[]> {
    const { account, node, contractService } = this.deps
    const payloads = await payloadsUnder(node, contractService, addressTag(account.getAddress()))
    const opened = await Promise.all(payloads.map((payload) => openFirstMessage(account, payload)))
    return opened.filter((message) => message !== undefined)
  }
}

/** An answer to request `requestId`. Only those who hold the id can write or read one. */
export const answerPost = (requestId: string, bytes: Uint8Array): Promise<NoticeboardPost> =>
  sealMessage(answerSecret(requestId), bytes)

/** The answers to request `requestId`, oldest first. */
export const readAnswers = (
  node: LogReader,
  contractService: ContractClasses,
  requestId: string,
): Promise<Uint8Array[]> => readMessages(node, contractService, answerSecret(requestId))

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

async function sealMessage(secret: Uint8Array, bytes: Uint8Array): Promise<NoticeboardPost> {
  const key = linkKeyFromSecret(secret)
  return {
    tag: await linkTag(await linkSecret(LinkKind.Request, key.seed)),
    payload: sealLinkPayload(LinkKind.Request, key, bytes),
  }
}

async function readMessages(
  node: LogReader,
  contractService: ContractClasses,
  secret: Uint8Array,
): Promise<Uint8Array[]> {
  const { seed } = linkKeyFromSecret(secret)
  const tag = await linkTag(await linkSecret(LinkKind.Request, seed))
  return (await payloadsUnder(node, contractService, tag)).flatMap((payload) => {
    const bytes = openLinkPayload(LinkKind.Request, seed, payload)
    return bytes ? [bytes] : []
  })
}

async function payloadsUnder(
  node: LogReader,
  contractService: ContractClasses,
  tag: Fr,
): Promise<Fr[][]> {
  const tags = await classSiloedTags(contractService, DEFAULT_CONTRACTS.noticeboard, tag)
  const logs = (await queryAllPrivateLogsByTags(node, { tags })).flat()
  return logs.map(({ logData }) => logData.slice(1))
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

/** The nonce is constant because every key encrypts one message. */
const cipher = (key: Uint8Array) => gcm(key, new Uint8Array(12))

export async function sealFirstMessage(
  from: MessageAccount,
  to: AztecAddress,
  bytes: Uint8Array,
): Promise<NoticeboardPost> {
  if (bytes.length > MAX_ACCOUNT_MESSAGE_BYTES) {
    throw new Error(`an account message holds at most ${MAX_ACCOUNT_MESSAGE_BYTES} bytes`)
  }
  const oneTimeKey = GrumpkinScalar.random()
  const oneTime = await agree(oneTimeKey, await to.toAddressPoint())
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
  return { tag: addressTag(to), payload: [(await generatePublicKey(oneTimeKey)).x, ...fields] }
}

/** The sender and bytes of a first message to `me`, or undefined for anything else under its tag. */
export async function openFirstMessage(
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
