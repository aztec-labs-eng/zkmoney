import { Fr } from "@aztec-labs/aztec.js/fields"
import { PRIVATE_LOG_CIPHERTEXT_LEN } from "@aztec-labs/constants"
import { Point } from "@aztec-labs/foundation/curves/grumpkin"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { CompleteAddress } from "@aztec-labs/stdlib/contract"
import { MAX_RPC_LEN } from "@aztec-labs/stdlib/interfaces/api-limit"
import { computeAddressSecret, deriveMasterIncomingViewingSecretKey } from "@aztec-labs/stdlib/keys"
import type { PrivateLogsByTagsFetcher } from "@aztec-labs/stdlib/logs"
import { DEFAULT_CONTRACTS } from "@obsidion/contracts"
import { beforeEach, describe, expect, it } from "vitest"
import {
  AccountMessages,
  answerPost,
  fillerPost,
  MAX_ACCOUNT_MESSAGE_BYTES,
} from "../../../src/services/noticeboard/accountMessages.js"
import { classSiloedTags } from "../../../src/services/noticeboard/classSiloedTags.js"
import {
  bundledNoticeboard,
  type NoticeboardPost,
} from "../../../src/services/noticeboard/noticeboard.js"

/** The Noticeboard as a node serves it: up to 100 tags a call. */
function noticeboard() {
  const posts = new Map<string, Fr[][]>()
  const calls: number[] = []
  const getPrivateLogsByTags = async ({ tags }: { tags: unknown[] }) => {
    if (tags.length > MAX_RPC_LEN) throw new Error("too many tags in one call")
    calls.push(tags.length)
    return tags.map((tag) =>
      (posts.get(String(tag)) ?? []).map((logData, blockNumber) => ({
        logData,
        blockNumber,
        txIndexWithinBlock: 0,
        logIndexWithinTx: 0,
      })),
    )
  }
  return {
    calls,
    node: { getPrivateLogsByTags } as unknown as PrivateLogsByTagsFetcher,
    async add({ tag, payload }: NoticeboardPost) {
      for (const siloed of await classSiloedTags(
        bundledNoticeboard,
        DEFAULT_CONTRACTS.noticeboard,
        tag,
      )) {
        const key = String(siloed)
        posts.set(key, [...(posts.get(key) ?? []), [tag, ...payload]])
      }
    },
  }
}

let board: ReturnType<typeof noticeboard>

beforeEach(() => {
  board = noticeboard()
})

async function newAccount() {
  const secret = Fr.random()
  const complete = await CompleteAddress.fromSecretKeyAndPartialAddress(secret, Fr.random())
  const preaddress = await complete.getPreaddress()
  const viewingKey = deriveMasterIncomingViewingSecretKey(secret)
  return {
    getAddress: () => complete.address,
    getEncryptionSecret: () => computeAddressSecret(preaddress, viewingKey),
  }
}

type Account = Awaited<ReturnType<typeof newAccount>>

const messagesOf = (account: Account) =>
  new AccountMessages({
    account,
    masterSecret: Fr.random(),
    node: board.node,
    contractService: bundledNoticeboard,
  })

const received = async (account: Account, history: AztecAddress[] = []) =>
  (await messagesOf(account).received(history)).map(({ from, bytes, first }) => ({
    from: from.toString(),
    bytes: new Uint8Array(bytes),
    first,
  }))

const longest = new Uint8Array(MAX_ACCOUNT_MESSAGE_BYTES).fill(9)

describe("AccountMessages", () => {
  it("delivers a first message to its recipient alone, with its sender", async () => {
    const [alice, bob, carol] = [await newAccount(), await newAccount(), await newAccount()]

    await board.add(await messagesOf(alice).postFor(bob.getAddress(), longest, []))

    expect(await received(bob)).toEqual([
      { from: alice.getAddress().toString(), bytes: longest, first: true },
    ])
    expect(await received(carol)).toEqual([])
  })

  it("drops a first message that names a sender whose key its writer does not hold", async () => {
    const [alice, bob, mallory] = [await newAccount(), await newAccount(), await newAccount()]
    const forged = { ...mallory, getAddress: alice.getAddress }

    await board.add(await messagesOf(forged).postFor(bob.getAddress(), longest, []))

    expect(await received(bob)).toEqual([])
  })

  it("reads past posts under the account's address that do not open", async () => {
    const [alice, bob] = [await newAccount(), await newAccount()]
    const { tag, payload } = await messagesOf(alice).postFor(bob.getAddress(), longest, [])
    for (const at of payload.keys())
      await board.add({
        tag,
        payload: payload.map((field, i) => (i === at ? field.add(Fr.ONE) : field)),
      })
    await board.add({ tag, payload: [] })
    await board.add({ tag, payload })

    expect(await received(bob)).toHaveLength(1)
  })

  it("reads one message from each of 50 people in five calls", async () => {
    const bob = await newAccount()
    const people = await Promise.all(Array.from({ length: 50 }, newAccount))
    const history = people.map((person) => person.getAddress())
    for (const person of people)
      await board.add(
        await messagesOf(person).postFor(bob.getAddress(), Uint8Array.of(1), [bob.getAddress()]),
      )
    board.calls.length = 0

    expect(await received(bob, history)).toHaveLength(50)
    // His address, then two rounds of four tags a person: the round with their message, and the next.
    expect(board.calls).toEqual([1, 100, 100, 100, 100])
  })

  it("reads past a message that a reorg dropped, and does not reuse a later index", async () => {
    const [alice, bob] = [await newAccount(), await newAccount()]
    const history = [bob.getAddress()]
    const postFor = (byte: number) =>
      messagesOf(alice).postFor(bob.getAddress(), Uint8Array.of(byte), history)
    const kept = board
    board = noticeboard()
    await board.add(await postFor(1))
    const second = await postFor(2)
    await kept.add(second)
    board = kept

    const third = await postFor(3)
    await board.add(third)

    expect(third.tag.equals(second.tag)).toBe(false)
    const bytes = (await received(bob, [alice.getAddress()])).map((message) => [...message.bytes])
    expect(bytes).toEqual([[2], [3]])
  })

  it("makes every kind of post look the same", async () => {
    const [alice, bob] = [await newAccount(), await newAccount()]
    const messages = messagesOf(alice)
    const posts = await Promise.all(
      Array.from({ length: 8 }, () => [
        messages.postFor(bob.getAddress(), Uint8Array.of(1), []),
        messages.postFor(bob.getAddress(), Uint8Array.of(1), [bob.getAddress()]),
        messages.ownCopy(longest),
        answerPost(Fr.random().toString(), Uint8Array.of(1)),
        fillerPost(),
      ]).flat(),
    )

    for (const { payload } of posts) {
      expect(payload).toHaveLength(PRIVATE_LOG_CIPHERTEXT_LEN)
      expect(payload.every((field) => field.toBuffer()[0] === 0)).toBe(true)
      await expect(Point.fromXAndSign(payload[0]!, true)).resolves.toBeDefined()
    }
  })

  it("refuses a message that does not fit", async () => {
    const [alice, bob] = [await newAccount(), await newAccount()]
    const tooLong = new Uint8Array(MAX_ACCOUNT_MESSAGE_BYTES + 1)

    await expect(messagesOf(alice).postFor(bob.getAddress(), tooLong, [])).rejects.toMatchObject({
      code: "invariant",
    })
  })
})
