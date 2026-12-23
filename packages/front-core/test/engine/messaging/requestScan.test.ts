// @vitest-environment node
/**
 * What a wallet reads of the requests other accounts posted to it. Two accounts with real keys post
 * to one in-memory Noticeboard, and each scans it into a requests store over memory.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { WalletError } from "@obsidion/core/errors"
import {
  AccountMessages,
  answerPost,
  bundledLinkLocator,
  type ContractClasses,
  LinkKind,
  linkRecordPayloads,
  linkSecret,
  linkTag,
  sealLinkPayload,
} from "@obsidion/sdk"
import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { bundledNoticeboard } from "../../../../sdk/src/services/noticeboard/noticeboard"
import {
  fakeNoticeboard,
  messageAccount,
} from "../../../../sdk/test/utils/noticeboard/fakeNoticeboard"
import {
  encodeRequestMessage,
  type RequestMessage,
} from "../../../src/core/paymentRequest/requestMessages"
import {
  encodeSplit,
  type Split,
  splitLinkKey,
  splitShareRequestId,
  splitShareRows,
} from "../../../src/core/split"
import { createRequests } from "../../../src/engine/messaging/requests"
import { scanRequests, type RequestScanDeps } from "../../../src/engine/messaging/requestScan"
import { openDatabase } from "../../../src/engine/store/database"
import { memoryBackend, type MemoryBackend } from "../../../src/engine/store/memoryBackend"
import { memoryStore } from "../../../src/engine/store/store"

const TOKEN = { address: `0x${"0a".repeat(32)}`, symbol: "DAI", decimals: 18 }
const NETWORK = "aztec-test"
const ID = `0x${"0c".repeat(32)}`

let board: ReturnType<typeof fakeNoticeboard>
/** Who holds each tag: the Registry as every wallet reads it. */
let registry: Map<string, string>

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {})
  board = fakeNoticeboard()
  registry = new Map()
})

type Person = Awaited<ReturnType<typeof person>>

async function person(tag: string) {
  const account = await messageAccount()
  registry.set(tag, account.getAddress().toString())
  return { tag, account, address: account.getAddress(), secret: Fr.random() }
}

/** Every contract at its bundled class. */
const classes: ContractClasses = {
  getArtifactForClass: (id, contract) => bundledOf(contract).getArtifactForClass(id, contract),
  getKnownClassIds: (contract) => bundledOf(contract).getKnownClassIds(contract),
}
const bundledOf = (contract: string) =>
  contract === DEFAULT_CONTRACTS.linkLocator ? bundledLinkLocator : bundledNoticeboard

const messagesOf = ({ account, secret }: Person) =>
  new AccountMessages({
    account,
    masterSecret: secret,
    node: board.node,
    contractService: bundledNoticeboard,
  })

const post = async (from: Person, to: AztecAddress, message: RequestMessage) =>
  board.add(await messagesOf(from).postFor(to, encodeRequestMessage(message), []))

/** `who`'s wallet on one device, whose database outlives a reload. */
async function device(who: Person, over: Partial<RequestScanDeps> = {}) {
  const backend: MemoryBackend = memoryBackend()
  const open = () => {
    const db = openDatabase(backend)
    const requests = createRequests({
      db,
      payments: memoryStore({ rows: [], deposits: [], loaded: true, failed: false }),
      legacy: db,
      milestones: { reached: () => false },
    })
    const ready = {
      wallet: { node: board.node as unknown as AztecNode, networkId: NETWORK },
      account: who.account,
      contractService: classes,
      token: { metadata: TOKEN },
    }
    const deps = {
      db,
      requests,
      secretKey: async () => who.secret,
      tag: () => who.tag,
      counterparties: async () => [],
      addressOf: async (tag: string) => registry.get(tag) ?? null,
      admits: async () => true,
      now: () => 1_000_000,
      ...over,
    } as unknown as RequestScanDeps
    return {
      requests,
      scan: () => scanRequests(deps, ready, new AbortController().signal),
    }
  }
  return { ...open(), reload: open }
}

const requestFrom = (tag: string, over = {}) => ({
  requestId: ID,
  requesterTag: tag,
  amountAtomic: 5n * 10n ** 18n,
  tokenAddress: TOKEN.address,
  networkId: NETWORK,
  note: "Lunch",
  ...over,
})

/** `from` asks `to` for funds: the request, and the copy for its own next device. */
async function ask(from: Person, to: Person) {
  const request = requestFrom(from.tag)
  await post(from, to.address, { type: "request", request })
  const copy = { type: "ownCopy", request, to: { tag: to.tag, address: to.address.toString() } }
  await board.add(await messagesOf(from).ownCopy(encodeRequestMessage(copy as RequestMessage)))
}

/** Publishes `from`'s first split, one share owed by each of `payers`, and returns its seed. */
async function publishSplit(from: Person, payers: Person[], over: Partial<Split> = {}) {
  const split: Split = {
    createdAt: 1,
    note: "Cabin",
    token: TOKEN,
    requester: { tag: from.tag, address: from.address.toString() },
    mineAtomic: 0n,
    shares: payers.map(({ tag }) => ({ payer: { tag }, amountAtomic: 7n, state: "owed" })),
    cancelled: false,
    ...over,
  }
  const key = splitLinkKey(from.secret, 0)
  const tag = await linkTag(await linkSecret(LinkKind.Split, key.seed))
  for (const part of linkRecordPayloads({ version: 1, bytes: encodeSplit(split) }))
    await board.add({ tag, payload: sealLinkPayload(LinkKind.Split, key, part) }, [
      bundledLinkLocator,
      DEFAULT_CONTRACTS.linkLocator,
    ])
  return { split, seed: key.seed }
}

describe("scanRequests", () => {
  it("files a request at its payer, and its copy on the requester's new device", async () => {
    const [alice, bob] = [await person("alice"), await person("bob")]
    await ask(alice, bob)
    const [atAlice, atBob] = [await device(alice), await device(bob)]
    await Promise.all([atAlice.scan(), atBob.scan()])

    expect(await atBob.requests.all()).toMatchObject([
      {
        id: ID,
        direction: "incoming",
        contactTag: "alice",
        requesterAddress: alice.address.toString(),
        amountAtomic: "5000000000000000000",
        note: "Lunch",
        status: "pending",
      },
    ])
    expect(await atAlice.requests.all()).toMatchObject([
      { id: ID, direction: "outgoing", contactTag: "bob", payerAddress: bob.address.toString() },
    ])
  })

  it("drops a request whose tag its sender does not hold, or in another token or network", async () => {
    await person("alice")
    const [bob, mallory] = [await person("bob"), await person("mallory")]
    for (const request of [
      requestFrom("alice"),
      requestFrom("mallory", { tokenAddress: `0x${"0b".repeat(32)}` }),
      requestFrom("mallory", { networkId: "other" }),
    ])
      await post(mallory, bob.address, { type: "request", request })
    const atBob = await device(bob)
    await atBob.scan()
    expect(await atBob.requests.all()).toEqual([])
  })

  it("takes a decline only from the account the request went to", async () => {
    const [alice, bob, mallory] = [
      await person("alice"),
      await person("bob"),
      await person("mallory"),
    ]
    await ask(alice, bob)
    const atAlice = await device(alice)
    await post(mallory, alice.address, { type: "declined", requestId: ID })
    await atAlice.scan()
    expect((await atAlice.requests.all())[0]?.status).toBe("pending")

    await post(bob, alice.address, { type: "declined", requestId: ID })
    await atAlice.scan()
    const [declined] = await atAlice.requests.all()
    expect(declined).toMatchObject({ status: "declined", declinedAt: expect.any(Number) })
  })

  it("keeps a decline that arrives before its request until the request is known", async () => {
    const [alice, bob] = [await person("alice"), await person("bob")]
    await post(bob, alice.address, { type: "declined", requestId: ID })
    const atAlice = await device(alice)
    await atAlice.scan()
    await ask(alice, bob)
    const reloaded = atAlice.reload()
    await reloaded.scan()
    expect((await reloaded.requests.all())[0]?.status).toBe("declined")
  })

  it("files a split's share at the person it names", async () => {
    const [alice, bob] = [await person("alice"), await person("bob")]
    const { seed } = await publishSplit(alice, [bob])
    await post(alice, bob.address, { type: "splitShare", splitSeed: seed, share: 0 })
    const atBob = await device(bob)
    await atBob.scan()
    expect(await atBob.requests.all()).toMatchObject([
      {
        id: splitShareRequestId(seed, 0),
        contactTag: "alice",
        requesterAddress: alice.address.toString(),
        amountAtomic: "7",
        status: "pending",
        splitShare: true,
      },
    ])
  })

  it("drops a share that is someone else's, settled, cancelled or sent by another account", async () => {
    const alice = await person("alice")
    const share = { payer: { tag: "bob" }, amountAtomic: 7n, state: "paidOutside" } as const
    const cases = [
      { over: { shares: [{ ...share, payer: { tag: "carol" }, state: "owed" as const }] } },
      { over: { shares: [share] } },
      { over: { cancelled: true } },
      { over: {}, sender: await person("mallory") },
    ]
    for (const { over, sender = alice } of cases) {
      board = fakeNoticeboard()
      const bob = await person("bob")
      const { seed } = await publishSplit(alice, [bob], over)
      await post(sender, bob.address, { type: "splitShare", splitSeed: seed, share: 0 })
      const atBob = await device(bob)
      await atBob.scan()
      expect(await atBob.requests.all()).toEqual([])
    }
  })

  it("hears from a split's payer under the pair's tags, also once their share is settled", async () => {
    const [alice, bob] = [await person("alice"), await person("bob")]
    const { split, seed } = await publishSplit(alice, [bob])
    const atAlice = await device(alice)
    const [row] = splitShareRows(split, 0, seed, NETWORK)
    await atAlice.requests.add({ ...row!, paidOutside: true })
    const request = requestFrom("bob")
    const message = encodeRequestMessage({ type: "request", request })
    await board.add(await messagesOf(bob).postFor(alice.address, message, [alice.address]))
    await atAlice.scan()
    expect(await atAlice.requests.get(ID)).toMatchObject({
      direction: "incoming",
      contactTag: "bob",
    })
  })

  it("holds a payment made another way for the requester to confirm", async () => {
    const [alice, bob] = [await person("alice"), await person("bob")]
    await ask(alice, bob)
    const atAlice = await device(alice)
    await atAlice.scan()
    const report = encodeRequestMessage({ type: "paidAnotherWay", method: 2 })
    await board.add(await answerPost(ID, report))
    await atAlice.scan()
    expect((await atAlice.requests.all())[0]).toMatchObject({
      status: "pending",
      claimedPaid: { method: 2 },
    })
  })

  it("reads the message again after a pass that could not reach the Registry", async () => {
    const [alice, bob] = [await person("alice"), await person("bob")]
    await ask(alice, bob)
    let down = true
    const atBob = await device(bob, {
      addressOf: async (tag) => {
        if (down) throw new WalletError("contact.unavailable")
        return registry.get(tag) ?? null
      },
    })
    await expect(atBob.scan()).rejects.toThrow()
    expect(await atBob.requests.all()).toEqual([])
    down = false
    await atBob.scan()
    expect(await atBob.requests.all()).toHaveLength(1)
  })

  it("admits no request from someone the user doesn't take them from", async () => {
    const [alice, bob] = [await person("alice"), await person("bob")]
    await ask(alice, bob)
    const atBob = await device(bob, { admits: async () => false })
    await atBob.scan()
    expect(await atBob.requests.all()).toEqual([])
  })
})
