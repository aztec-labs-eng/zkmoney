import {
  resolveRequests,
  selectFeed,
  type Contact,
  type FeedSources,
  type StoredRequest,
  type Transaction,
} from "@obsidion/front-core/headless"
import { describe, expect, it } from "vitest"
import { chatLines, chatPeople } from "../src/app/chats"
import type { ActivityItem } from "../src/protocol"

const NOW = 1_800_000_000_000
const HOUR = 3_600_000
const E18 = 10n ** 18n
const ADA = `0x${"ad".repeat(32)}`
const token = {
  address: "0xt",
  name: "DAI",
  symbol: "DAI",
  decimals: 18,
  logo: "",
  amount: 0,
  price: 1,
}

const sent = (over: Partial<Transaction> = {}): Transaction =>
  ({
    id: "op",
    txHash: "0xs1",
    action: "send",
    to: ADA,
    toTag: "ada",
    token,
    amountAtomic: 5n * E18,
    timestamp: NOW - 3 * HOUR,
    status: "success",
    ...over,
  } as Transaction)

const request = (over: Partial<StoredRequest>): StoredRequest => ({
  id: "req",
  contactTag: "ada",
  amountAtomic: (10n * E18).toString(),
  tokenDecimals: 18,
  asset: "DAI",
  direction: "outgoing",
  status: "pending",
  createdAt: NOW - 2 * HOUR,
  kind: "contact",
  ...over,
})

function linesOf(
  rows: Transaction[],
  stored: StoredRequest[],
  postOf: Parameters<typeof chatLines>[4] = () => undefined,
) {
  const requests = resolveRequests(stored, { rows, deposits: [] })
  const feed = selectFeed(
    {
      rows: { records: rows, loaded: true, failed: false },
      links: { records: [], loaded: true, failed: false },
      operations: { records: [], loaded: true, failed: false },
      requests,
      deposits: { records: [], loaded: true, failed: false },
      withdrawals: { records: [], hydrated: true },
      upgrades: { items: [], recipients: new Set(), loaded: true },
      moves: { records: [], loaded: true, failed: false },
      movesReplayed: true,
      oldVersionWithdrawals: [],
      bridgeIns: { records: [], hydrated: true },
      processing: new Map(),
      rotations: [],
      syncing: false,
      now: NOW,
    } satisfies FeedSources,
    {
      contacts: { rows: [], hydrated: true, failed: false },
      registrations: { records: [] },
    },
  )
  return chatLines(
    feed,
    requests,
    { tag: "ada", address: ADA, addressKind: "aztec-l2" },
    NOW,
    postOf,
  )
}

describe("chatLines", () => {
  it("is the web's contact chat: the transfers and the requests both ways, in its words", () => {
    const lines = linesOf(
      [sent()],
      [
        request({
          id: "asked",
          direction: "incoming",
          amountAtomic: (4n * E18).toString(),
          note: "pizza",
          createdAt: NOW - HOUR,
        }),
        request({ id: "asking" }),
      ],
    )

    expect(lines.map((l) => [l.id, l.side, l.amount, l.request?.incoming])).toEqual([
      ["0xs1", "right", "-$5.00", undefined],
      ["asking", "right", "$10.00", false],
      ["asked", "left", "$4.00", true],
    ])
    expect(lines[0]).toMatchObject({ activity: "0xs1", tick: "mined" })
    expect(lines[0].request).toBeUndefined()
    expect(lines[2]).toMatchObject({
      memo: "pizza",
      request: { id: "asked", incoming: true, amount: "4", note: "pizza" },
    })
  })

  it("answers only an open request: a declined one shows, struck, with no buttons", () => {
    const [line] = linesOf([], [request({ status: "declined" })])

    expect(line).toMatchObject({ struck: true, error: true })
    expect(line.request).toBeUndefined()
  })

  it("carries where a request's own message stands, and marks one that did not go out", () => {
    const lineOf = (post: "sending" | "failed") => linesOf([], [request({})], () => post)[0]

    expect(lineOf("sending")).toMatchObject({ error: false, request: { post: "sending" } })
    expect(lineOf("failed")).toMatchObject({ error: true, request: { post: "failed" } })
  })
})

describe("chatPeople", () => {
  const transfer = (tag: string, address?: string): ActivityItem => ({
    id: tag,
    ts: 1,
    direction: "out",
    pending: false,
    title: tag,
    amount: "-$1",
    kind: "transfer",
    state: "success",
    counterparty: { tag, ...(address && { address }) },
  })

  it("gives a page to each contact, each person a transfer names, and each a request names, once", () => {
    const book: Contact[] = [{ name: "Ada", tag: "ada", address: ADA }]
    const people = chatPeople(
      book,
      [transfer("ada", ADA), transfer("bo", "0xb0")],
      resolveRequests([request({ contactTag: "Cy" }), request({ contactTag: "bo" })], {
        rows: [],
        deposits: [],
      }),
    )

    expect([...people]).toEqual([
      ["ada", expect.objectContaining({ tag: "ada", address: ADA, addressKind: "aztec-l2" })],
      ["bo", { tag: "bo", address: "0xb0", addressKind: "aztec-l2" }],
      ["cy", { tag: "Cy", addressKind: "aztec-l2" }],
    ])
  })
})
