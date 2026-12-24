/**
 * Payment requests and split bills with no XMTP: encrypted posts on the Noticeboard, each sent in
 * one sponsored transaction. Each `describe` is a section of
 * internal-docs/proposals/onchain-payment-requests.md, and each test is one of its cases. Every
 * person has a PXE of their own.
 *
 * Run it on a light node, with no sandbox:
 *   pnpm test:e2e:onchain-requests
 * With BENCH=1 every send also reports its gates, gas and real proving time.
 */
import { answerPost, fillerPost } from "@obsidion/sdk"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"
import { encodeRequestMessage, type RequestInlinePacket } from "../../src/core/paymentRequest"
import {
  type Split,
  type SplitPayer,
  splitShareRequestId,
  splitShareRows,
  splitWithRequestStates,
} from "../../src/core/split"
import { requestTransition, type StoredRequest } from "../../src/engine/messaging/requests"
import { type Person, type RequestWorld, startRequestWorld, VOUCHER_SPENT } from "./requestPeople"

const BANK = 1
const VENMO = 2

let world: RequestWorld
let alice: Person
let bob: Person

beforeAll(async () => {
  world = await startRequestWorld()
})

afterAll(() => world.printMeasurements())

// Alice and Bob start every test as strangers with new accounts.
beforeEach(async () => {
  alice = await world.person("alice")
  bob = await world.person("bob")
})

const reportPaid = (id: string, method: number) => ({
  posts: [answerPost(id, encodeRequestMessage({ type: "paidAnotherWay", method })), fillerPost()],
})

/** The row Alice's wallet keeps of a request to `to`. */
const sentRow = (request: RequestInlinePacket, to: string): StoredRequest => ({
  id: request.requestId,
  contactTag: to,
  asset: world.token.symbol,
  direction: "outgoing",
  status: "pending",
  createdAt: Date.now(),
  kind: "contact",
  amountAtomic: request.amountAtomic.toString(),
  tokenDecimals: world.token.decimals,
  tokenAddress: world.token.address,
})

const statusOf = async (requester: Person, request: RequestInlinePacket, to: string) =>
  (await requester.resolve([sentRow(request, to)]))[0]!.status

/** A split that Alice made, with `amount` owed by each of `payers`. */
const splitBetween = (payers: SplitPayer[], amount = "10"): Split => ({
  createdAt: Math.floor(Date.now() / 1000) * 1000,
  note: "Weekend house",
  token: world.token,
  requester: { tag: "alice", address: alice.address.toString() },
  mineAtomic: world.units(amount),
  shares: payers.map((payer) => ({ payer, amountAtomic: world.units(amount), state: "owed" })),
  cancelled: false,
})

describe("a request to one person", () => {
  it("reaches a new account from someone it has no history with, by its address", async () => {
    const carol = await world.person("carol")
    const request = alice.newRequest("25", "Dinner")

    await alice.request("bob", request)

    expect(await bob.inbox()).toEqual([
      { from: "alice", first: true, message: { type: "request", request } },
    ])
    expect(await carol.inbox()).toEqual([])
  })

  it("reaches someone after an earlier request, by their shared secret", async () => {
    const [dinner, taxi] = [alice.newRequest("25", "Dinner"), alice.newRequest("8", "Taxi")]

    await alice.request("bob", dinner)
    await alice.request("bob", taxi)

    expect(await bob.inbox()).toEqual([
      { from: "alice", first: true, message: { type: "request", request: dinner } },
      { from: "alice", first: false, message: { type: "request", request: taxi } },
    ])
  })

  it.each([
    ["the requester paid", () => alice.pay("bob", world.units("5"))],
    ["who paid the requester", () => bob.pay("alice", world.units("5"))],
  ])("reaches someone %s before, by their shared secret", async (_, transfer) => {
    const request = alice.newRequest("25", "Dinner")

    await transfer()
    await alice.request("bob", request)

    expect(await bob.inbox()).toEqual([
      { from: "alice", first: false, message: { type: "request", request } },
    ])
  })

  it("stays open until the payer answers, then shows as paid by the payer's transfer", async () => {
    const request = alice.newRequest("25", "Dinner")
    await alice.request("bob", request)
    expect(await statusOf(alice, request, "bob")).toBe("pending")

    await bob.pay("alice", request.amountAtomic, request.requestId)

    expect(await statusOf(alice, request, "bob")).toBe("fulfilled")
  })

  it("shows as declined after the payer declines it", async () => {
    const request = alice.newRequest("25", "Dinner")
    await alice.request("bob", request)

    await bob.decline("alice", request.requestId)

    expect(await statusOf(alice, request, "bob")).toBe("declined")
  })
})

describe("a split", () => {
  it("tells ten tagged people in the transaction that publishes it", async () => {
    const tags = Array.from({ length: 10 }, (_, i) => `friend${i}`)
    const friends = await Promise.all(tags.map((tag) => world.person(tag)))
    const split = splitBetween(tags.map((tag) => ({ tag })))
    const splitSeed = alice.seedOf(0)
    const invitations = tags.map((tag, share) =>
      alice.messageTo(tag, { type: "splitShare", splitSeed, share }),
    )
    // Two calls of eight posts look the same for any split of 9 to 16 people.
    const fillers = Array.from({ length: 6 }, fillerPost)

    await alice.send("Split of ten", {
      split: { index: 0, version: 1, split },
      posts: [...invitations, ...fillers],
    })

    for (const [share, friend] of friends.entries())
      expect(await friend.inbox()).toEqual([
        { from: "alice", first: true, message: { type: "splitShare", splitSeed, share } },
      ])
    expect(await world.readSplit(splitSeed)).toEqual(split)
  })

  it("opens from its link alone, for a typed name or an open place", async () => {
    const split = splitBetween([{ name: "Erin" }, { open: true }])

    await alice.send("Split link", { split: { index: 0, version: 1, split } })

    expect(await world.readSplit(alice.seedOf(0))).toEqual(split)
    expect(await world.readSplit(bob.seedOf(0))).toBeUndefined()
  })

  it("hears back from the people it tagged, and lets each decline only their own share", async () => {
    const carol = await world.person("carol")
    const splitSeed = alice.seedOf(0)
    const split = splitBetween([{ tag: "bob" }, { tag: "carol" }])
    await alice.send("Split of two", {
      split: { index: 0, version: 1, split },
      posts: [
        alice.messageTo("bob", { type: "splitShare", splitSeed, share: 0 }),
        alice.messageTo("carol", { type: "splitShare", splitSeed, share: 1 }),
      ],
    })

    const taxi = bob.newRequest("8", "Taxi")
    await bob.request("alice", taxi)
    await bob.decline("alice", splitShareRequestId(splitSeed, 0))
    await bob.decline("alice", splitShareRequestId(splitSeed, 1))

    expect(await alice.inbox()).toContainEqual({
      from: "bob",
      first: false,
      message: { type: "request", request: taxi },
    })
    const rows = splitShareRows(split, 0, splitSeed, world.networkId)
    expect((await alice.resolve(rows)).map(({ status }) => status)).toEqual(["declined", "pending"])
    expect(await carol.inbox()).toHaveLength(1)
  })
})

describe("paying a share, and matching the payment", () => {
  it("lets a payer with no account report a bank payment, once, on the requester's voucher", async () => {
    const shares = Array.from({ length: 5 }, (_, i) => splitShareRequestId(alice.seedOf(0), i))
    const paidShare = shares[2]!
    await alice.send("Vouchers for five shares", { vouchersFor: shares })

    // The payer opens the link in their own browser. Its key is never deployed as an account.
    const payer = await world.payerWithoutAccount(paidShare)
    expect(await payer.isDeployed()).toBe(false)
    expect(await payer.vouchersLeft()).toBe(1)

    await payer.send("Bank payment report", reportPaid(paidShare, BANK))

    expect(await payer.vouchersLeft()).toBe(0)
    await expect(payer.send("Second report", reportPaid(paidShare, BANK))).rejects.toThrow(
      VOUCHER_SPENT,
    )
  })

  it("collects every share of a bill from six people who pay in four ways", async () => {
    const carol = await world.person("carol")
    const erin = await world.person("erin")
    const deposit = await alice.newDepositAddress()
    const split: Split = {
      ...splitBetween([
        { tag: "bob" },
        { tag: "carol" },
        { open: true }, // Dave, who pays from an Ethereum wallet.
        { name: "Erin" }, // Has an account, but Alice doesn't know her tag.
        { name: "Frank" }, // Pays by bank.
        { name: "Grace" }, // Pays by Venmo.
      ]),
      payDetails: { seed: "0x" + "11".repeat(16), methods: [BANK, VENMO] },
      deposit: { address: deposit.sipaAddress, deployment: "0x" + "22".repeat(4) },
    }
    const splitSeed = alice.seedOf(0)
    const shareId = (share: number) => splitShareRequestId(splitSeed, share)
    const rows = splitShareRows(split, 0, splitSeed, world.networkId)
    const states = async () => (await world.readSplit(splitSeed))!.shares.map(({ state }) => state)

    // Alice publishes the split, tells the two people she tagged, and sends the others its link.
    await alice.send("Split of six", {
      split: { index: 0, version: 1, split },
      posts: [
        alice.messageTo("bob", { type: "splitShare", splitSeed, share: 0 }),
        alice.messageTo("carol", { type: "splitShare", splitSeed, share: 1 }),
        ...Array.from({ length: 6 }, fillerPost),
      ],
    })
    await alice.send("Vouchers", { vouchersFor: [2, 3, 4, 5].map(shareId) })
    expect(await states()).toEqual(["owed", "owed", "owed", "owed", "owed", "owed"])

    // Bob and Carol find their shares in their wallets, and pay from their balances.
    for (const friend of [bob, carol]) {
      const [invitation] = await friend.inbox()
      if (invitation?.message.type !== "splitShare") throw new Error("no share arrived")
      const { splitSeed: seed, share } = invitation.message
      const bill = (await world.readSplit(seed))!
      expect(bill.shares[share]!.payer).toEqual({ tag: friend.tag })
      await friend.pay(
        bill.requester.tag,
        bill.shares[share]!.amountAtomic,
        splitShareRequestId(seed, share),
      )
    }

    // Dave sends DAI from Ethereum to the split's address. Alice's wallet claims it.
    await world.payFromEthereum(deposit, split.shares[2]!.amountAtomic)
    await alice.claimDeposit(deposit)

    // Erin opens the link, picks her name and pays from her balance.
    await erin.pay("alice", split.shares[3]!.amountAtomic, shareId(3))

    // Frank and Grace have no account. They pay elsewhere and tap "I've paid".
    const frank = await world.payerWithoutAccount(shareId(4))
    await frank.send("Bank payment report", reportPaid(shareId(4), BANK))
    const grace = await world.payerWithoutAccount(shareId(5))
    await grace.send("Venmo payment report", reportPaid(shareId(5), VENMO))

    // Alice sees four payments, and two reports to check against her bank and Venmo.
    const seen = await alice.resolve(rows)
    expect(seen.map(({ status, claimedPaid }) => claimedPaid?.method ?? status)).toEqual([
      "fulfilled",
      "fulfilled",
      "fulfilled",
      "fulfilled",
      BANK,
      VENMO,
    ])

    // She confirms both and publishes the split again.
    const confirmed = rows.map((row, share) =>
      share < 4 ? row : requestTransition(row, { type: "paidOutside" }, "pending")!,
    )
    const settled = splitWithRequestStates(split, 0, await alice.resolve(confirmed))!
    await alice.send("Split, all paid", { split: { index: 0, version: 2, split: settled } })

    // Everyone with the link now sees the whole bill paid.
    expect(await states()).toEqual(["paid", "paid", "paid", "paid", "paidOutside", "paidOutside"])
    expect((await alice.balance()).value).toBe(world.units("40"))
  })
})

describe("a new device", () => {
  it("finds the requests the account sent, their answers, and the requests it received", async () => {
    const [dinner, taxi] = [alice.newRequest("25", "Dinner"), alice.newRequest("8", "Taxi")]
    await alice.request("bob", dinner)
    await alice.request("bob", taxi)
    await bob.decline("alice", dinner.requestId)
    await bob.pay("alice", taxi.amountAtomic, taxi.requestId)
    const carol = await world.person("carol")
    const [rent, power] = [carol.newRequest("900", "Rent"), carol.newRequest("40", "Power")]
    await carol.request("alice", rent)
    await carol.request("alice", power)

    const newPhone = await alice.onNewDevice()

    const sent = await newPhone.sentRequests()
    expect(sent.map(({ request, to }) => [request.requestId, to])).toEqual([
      [dinner.requestId, { tag: "bob", address: bob.address.toString() }],
      [taxi.requestId, { tag: "bob", address: bob.address.toString() }],
    ])
    expect(await statusOf(newPhone, dinner, "bob")).toBe("declined")
    expect(await statusOf(newPhone, taxi, "bob")).toBe("fulfilled")
    const requests = (await newPhone.inbox()).filter(({ message }) => message.type === "request")
    expect(requests).toEqual([
      { from: "carol", first: true, message: { type: "request", request: rent } },
      { from: "carol", first: false, message: { type: "request", request: power } },
    ])
  })
})

describe("privacy", () => {
  it("makes a first request, a later one, a decline and a bank report look the same", async () => {
    const [dinner, taxi] = [alice.newRequest("25", "Dinner"), alice.newRequest("8", "Taxi")]
    const share = splitShareRequestId(alice.seedOf(0), 0)
    await alice.send("Link with a voucher", {
      split: { index: 0, version: 1, split: splitBetween([{ name: "Frank" }]) },
      vouchersFor: [share],
    })
    const payer = await world.payerWithoutAccount(share)

    const first = await alice.request("bob", dinner)
    const later = await alice.request("bob", taxi)
    const declined = await bob.decline("alice", dinner.requestId)
    const report = await payer.send("Bank payment report", reportPaid(share, BANK))

    expect([later, declined, report]).toEqual([first, first, first])
  })
})
