import { Fr } from "@aztec-labs/aztec.js/fields"
import { PRIVATE_LOG_CIPHERTEXT_LEN } from "@aztec-labs/constants"
import { Point } from "@aztec-labs/foundation/curves/grumpkin"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { MAX_LOGS_PER_TAG } from "@aztec-labs/stdlib/interfaces/api-limit"
import { beforeEach, describe, expect, it } from "vitest"
import {
  AccountMessages,
  answerPost,
  fillerPost,
  MAX_ACCOUNT_MESSAGE_BYTES,
} from "../../../src/services/noticeboard/accountMessages.js"
import { bundledNoticeboard } from "../../../src/services/noticeboard/noticeboard.js"
import { fakeNoticeboard, messageAccount } from "../../utils/noticeboard/fakeNoticeboard.js"

let board: ReturnType<typeof fakeNoticeboard>

beforeEach(() => {
  board = fakeNoticeboard()
})

type Account = Awaited<ReturnType<typeof messageAccount>>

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
    const [alice, bob, carol] = [
      await messageAccount(),
      await messageAccount(),
      await messageAccount(),
    ]

    await board.add(await messagesOf(alice).postFor(bob.getAddress(), longest, []))

    expect(await received(bob)).toEqual([
      { from: alice.getAddress().toString(), bytes: longest, first: true },
    ])
    expect(await received(carol)).toEqual([])
  })

  it("drops a first message that names a sender whose key its writer does not hold", async () => {
    const [alice, bob, mallory] = [
      await messageAccount(),
      await messageAccount(),
      await messageAccount(),
    ]
    const forged = { ...mallory, getAddress: alice.getAddress }

    await board.add(await messagesOf(forged).postFor(bob.getAddress(), longest, []))

    expect(await received(bob)).toEqual([])
  })

  it("reads past posts under the account's address that do not open", async () => {
    const [alice, bob] = [await messageAccount(), await messageAccount()]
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
    const bob = await messageAccount()
    const people = await Promise.all(Array.from({ length: 50 }, messageAccount))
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
    const [alice, bob] = [await messageAccount(), await messageAccount()]
    const history = [bob.getAddress()]
    const postFor = (byte: number) =>
      messagesOf(alice).postFor(bob.getAddress(), Uint8Array.of(byte), history)
    const kept = board
    board = fakeNoticeboard()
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

  it("resumes from its positions, and takes a message a reorg put in the last one's place", async () => {
    const [alice, bob] = [await messageAccount(), await messageAccount()]
    const people = [alice.getAddress()]
    const send = async (on: ReturnType<typeof fakeNoticeboard>, byte: number) =>
      on.add(
        await messagesOf(alice).postFor(bob.getAddress(), Uint8Array.of(byte), [bob.getAddress()]),
      )
    await send(board, 1)
    await send(board, 2)
    const read = await messagesOf(bob).receivedAfter(people, { next: {} })
    expect(read.messages.map(({ bytes }) => bytes[0])).toEqual([1, 2])

    await send(board, 3)
    const resumed = await messagesOf(bob).receivedAfter(people, read.positions)
    expect(resumed.messages.map(({ bytes }) => bytes[0])).toEqual([2, 3])

    board = fakeNoticeboard()
    await send(board, 1)
    await send(board, 4)
    const reorged = await messagesOf(bob).receivedAfter(people, read.positions)
    expect(reorged.messages.map(({ bytes }) => bytes[0])).toEqual([4])
  })

  it("reads the senders in turns, and keeps the ones a turn leaves out", async () => {
    const [alice, bob, carol] = [
      await messageAccount(),
      await messageAccount(),
      await messageAccount(),
    ]
    const people = [alice.getAddress(), carol.getAddress()]
    for (const [byte, person] of [alice, carol].entries())
      await board.add(
        await messagesOf(person).postFor(bob.getAddress(), Uint8Array.of(byte), [bob.getAddress()]),
      )

    const second = await messagesOf(bob).receivedAfter(people, { next: {}, turn: 1 })
    expect(second.messages.map(({ bytes }) => bytes[0])).toEqual([1])
    expect(second.positions.turn).toBeUndefined()
    const first = await messagesOf(bob).receivedAfter([], second.positions)
    expect(first.messages.map(({ bytes }) => bytes[0])).toEqual([0, 1])
  })

  it("reads junk under the account's address a bounded number of pages at a time", async () => {
    const [alice, bob] = [await messageAccount(), await messageAccount()]
    const { tag, payload } = await messagesOf(alice).postFor(bob.getAddress(), Uint8Array.of(1), [])
    for (let i = 0; i < 5 * MAX_LOGS_PER_TAG; i++) await board.add({ tag, payload: [] })
    await board.add({ tag, payload })

    const read = await messagesOf(bob).receivedAfter([], { next: {} })
    expect(read).toMatchObject({ messages: [], more: true })
    const rest = await messagesOf(bob).receivedAfter([], read.positions)
    expect(rest.more).toBe(false)
    expect(rest.messages).toHaveLength(1)

    // Past the reorg margin, nothing already read comes back.
    board.pass(100)
    await board.add({ tag, payload })
    const later = await messagesOf(bob).receivedAfter([], rest.positions)
    const end = later.positions.first!
    const settled = await messagesOf(bob).receivedAfter([], later.positions)
    expect(settled.messages).toHaveLength(1)
    expect(settled.positions.first).toEqual(end)
  })

  it("makes every kind of post look the same", async () => {
    const [alice, bob] = [await messageAccount(), await messageAccount()]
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
    const [alice, bob] = [await messageAccount(), await messageAccount()]
    const tooLong = new Uint8Array(MAX_ACCOUNT_MESSAGE_BYTES + 1)

    await expect(messagesOf(alice).postFor(bob.getAddress(), tooLong, [])).rejects.toMatchObject({
      code: "invariant",
    })
  })
})
