// The account's requests as the app hears them: front-core's lists, in the bridge's words.
import {
  createRequests,
  memoryBackend,
  memoryStore,
  openDatabase,
  type ListedRequest,
  type PaymentRequest,
  type StoredRequest,
  type TokenTransaction,
} from "@obsidion/front-core"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { engineRequest, openRequestLists, type RequestsDeps } from "../src/app/requests"
import type { EngineRequest } from "../src/protocol"
import { account, holding, running, SIGN_IN } from "./harness"

const NOW = 1_700_000_000_000
const HOUR = 3_600_000
const BOB = `0x${"2e".repeat(32)}`
const ORIGIN = "https://wallet.test"
/** Below the field's modulus, as a link encodes it. */
const TOKEN = `0x${"1c".repeat(32)}`
/** A link's id is a full field, as its link encodes it. */
const LINK = `0x${"00".repeat(31)}0a`

const stored = (over: Partial<StoredRequest>): StoredRequest => ({
  id: "0x01",
  contactTag: "bob",
  amount: 5,
  asset: "DAI",
  direction: "outgoing",
  status: "pending",
  createdAt: NOW - HOUR,
  kind: "contact",
  tokenAddress: TOKEN,
  amountAtomic: "5000000",
  tokenDecimals: 6,
  ...over,
})

/** Bob's receive that carries `requestId` and pays its 5 DAI. */
const paidBy = (requestId: string) =>
  ({
    id: "0xpaid",
    action: "receive",
    status: "success",
    txHash: "0xpaid",
    timestamp: NOW,
    from: "bob",
    senderL2Address: BOB,
    requestId,
    amountAtomic: 5_000_000n,
    token: {
      address: TOKEN,
      name: "DAI",
      symbol: "DAI",
      decimals: 6,
      logo: "",
      amount: 5,
      price: 1,
    },
  } as TokenTransaction)

const set = <T>(records: T[], over = {}) => ({ records, loaded: true, failed: false, ...over })

/** The account's lists over `rows`, the one with id 0x02 paid by Bob. */
async function opened(rows: StoredRequest[], book = set([])) {
  const receives = rows.flatMap((r) => (r.id === "0x02" ? [paidBy(r.id)] : []))
  const requests = createRequests({
    db: openDatabase(memoryBackend()),
    payments: memoryStore({ rows: receives, deposits: [], loaded: true, failed: false }).readonly,
  })
  for (const row of rows) await requests.add(row)
  await requests.ready
  const approved: string[] = []
  const deps: RequestsDeps = {
    requests,
    paying: memoryStore(set(receives)).readonly,
    contacts: {
      view: memoryStore(book).readonly,
      approveAutoAdded: async (address) => void approved.push(address),
    },
    now: Date.now,
    linkOrigin: ORIGIN,
    tag: "ada",
  }
  return { ...openRequestLists(deps), requests, approved }
}

let open: ReturnType<typeof running> | undefined
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
})
afterEach(() => {
  open?.stop()
  open?.engine.close()
  open = undefined
  vi.useRealTimers()
})

describe("openRequestLists", () => {
  it("lists the requests the account made and those made to it, each in its state", async () => {
    const { list } = await opened([
      stored({ id: LINK, kind: "link", contactTag: "", networkId: "net", requesterTag: "ada" }),
      stored({ id: "0x02", createdAt: NOW - 2 * HOUR }),
      stored({ id: "0x03", createdAt: NOW - 3 * HOUR, expiresAt: NOW - HOUR }),
      stored({ id: "0x04", contactTag: "carol", direction: "incoming", createdAt: NOW - 4 * HOUR }),
    ])
    const amount = { atomic: "5000000", decimals: 6 }
    expect(list.get()).toEqual({
      sent: [
        {
          id: LINK,
          direction: "outgoing",
          kind: "link",
          amount,
          status: "pending",
          createdAt: NOW - HOUR,
          url: expect.stringMatching(/^https:\/\/wallet\.test\//),
        },
        {
          id: "0x02",
          direction: "outgoing",
          kind: "contact",
          tag: "bob",
          amount,
          status: "fulfilled",
          createdAt: NOW - 2 * HOUR,
          payer: { tag: "bob", address: BOB },
        },
        {
          id: "0x03",
          direction: "outgoing",
          kind: "contact",
          tag: "bob",
          amount,
          status: "expired",
          createdAt: NOW - 3 * HOUR,
          expiresAt: NOW - HOUR,
        },
      ],
      received: [
        {
          id: "0x04",
          direction: "incoming",
          kind: "contact",
          tag: "carol",
          amount,
          status: "pending",
          createdAt: NOW - 4 * HOUR,
          fromNonContact: true,
        },
      ],
      nonContact: 1,
      complete: true,
      unavailable: false,
    })
  })

  it("hides the requests made to the account while its contacts cannot be read", async () => {
    const { list } = await opened(
      [stored({ id: "0x01" }), stored({ id: "0x04", contactTag: "carol", direction: "incoming" })],
      set([], { failed: true }),
    )
    expect(list.get()).toMatchObject({ received: [], nonContact: 0, unavailable: true })
    expect(list.get().sent.map((r) => r.id)).toEqual(["0x01"])
  })

  it("lists a request expired once its expiry passes", async () => {
    const { list } = await opened([stored({ expiresAt: NOW + HOUR })])
    const stop = list.subscribe(() => {})
    expect(list.get().sent.map((r) => r.status)).toEqual(["pending"])
    await vi.advanceTimersByTimeAsync(2 * HOUR)
    expect(list.get().sent.map((r) => r.status)).toEqual(["expired"])
    stop()
  })
})

describe("the engine's requests", () => {
  it("publishes the account's requests, and approves who paid one it made once it signs in", async () => {
    const asked = await opened([stored({ id: "0x02" })])
    const page = (open = running(holding(account({ requests: asked }))))
    await vi.advanceTimersByTimeAsync(0)
    await page.request("signIn", SIGN_IN)
    await vi.advanceTimersByTimeAsync(0)
    expect(page.states.at(-1)?.account?.requests?.sent).toMatchObject([
      { id: "0x02", status: "fulfilled", payer: { tag: "bob", address: BOB } },
    ])
    expect(asked.approved).toEqual([BOB])
    expect((await asked.requests.all()).map((r) => r.payerApproved)).toEqual([true])
  })
})

describe("engineRequest", () => {
  const listed = (over: Partial<PaymentRequest>): ListedRequest => ({
    request: { ...stored({}), ...over, status: "pending" },
    state: "pending",
    fromNonContact: false,
  })

  it.each<[string, Partial<PaymentRequest>, Partial<EngineRequest>]>([
    [
      "a row from before atomic amounts, in cents",
      { amountAtomic: undefined, tokenDecimals: undefined, amount: 5 },
      { amount: { atomic: "500", decimals: 2 } },
    ],
    [
      "a published short link",
      { shortLink: "https://zk.money/r#s" },
      { shortUrl: "https://zk.money/r#s" },
    ],
    ["a reminded payer", { remindedAt: NOW }, { remindedAt: NOW }],
    ["a note", { note: "lunch" }, { note: "lunch" }],
  ])("carries %s", (_, over, expected) => {
    expect(engineRequest(listed(over), () => null)).toMatchObject(expected)
  })

  it("shares the link of a link the account made, and of no other request", () => {
    const share = () => `${ORIGIN}/pay/ada#x`
    const urls = (
      [
        { kind: "link", direction: "outgoing" },
        { kind: "link", direction: "incoming" },
        { kind: "contact", direction: "outgoing" },
      ] as const
    ).map((over) => engineRequest(listed(over), share).url)
    expect(urls).toEqual([`${ORIGIN}/pay/ada#x`, undefined, undefined])
  })
})
