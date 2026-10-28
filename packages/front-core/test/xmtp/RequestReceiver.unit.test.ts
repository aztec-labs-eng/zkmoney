import { describe, it, expect } from "vitest"
import type { AztecPaymentRequestContent } from "@obsidion/sdk"

import { RequestReceiver, fulfillmentSatisfiesRequest } from "../../src/xmtp/RequestReceiver"
import type { TokenTransaction } from "../../src/types/transactions"
import { createRequests, type Requests } from "../../src/engine/requests"
import { openDatabase } from "../../src/engine/database"
import { memoryBackend } from "../../src/engine/memoryBackend"
import { memoryStore } from "../../src/engine/store"
import { incomingRequestToRow } from "../../src/xmtp/incomingRequestRow"
import type {
  IncomingRequestInput,
  OwnInboxResolver,
  RequestSenderPolicy,
  RequestStoreWrites,
  RequestTagBindingResolver,
  StoredRequestView,
} from "../../src/xmtp/requestReceiverTypes"

interface ApplyCall {
  requestId: string
  status: "accepted"
  patch?: { signingPubkey?: string; joinerL2Address?: string }
}

class FakeStore implements RequestStoreWrites {
  addLinkJoin?: RequestStoreWrites["addLinkJoin"]
  recordOwnRequest?: RequestStoreWrites["recordOwnRequest"]
  added: IncomingRequestInput[] = []
  declined: string[] = []
  applies: ApplyCall[] = []
  insertResult = true
  applyResult = true
  throwOnAdd = false
  rows: Record<string, StoredRequestView> = {}

  async findById(requestId: string): Promise<StoredRequestView | null> {
    return this.rows[requestId] ?? null
  }

  async addIncomingRequest(input: IncomingRequestInput): Promise<{ inserted: boolean }> {
    if (this.throwOnAdd) throw new Error("storage down")
    this.added.push(input)
    return { inserted: this.insertResult }
  }

  async decline(requestId: string): Promise<{ applied: boolean }> {
    this.declined.push(requestId)
    return { applied: this.applyResult }
  }

  async accept(
    requestId: string,
    patch?: { signingPubkey?: string; joinerL2Address?: string },
  ): Promise<{ applied: boolean }> {
    this.applies.push({ requestId, status: "accepted", ...(patch ? { patch } : {}) })
    return { applied: this.applyResult }
  }
}

const TOKEN = "0x" + "aa".repeat(32)
const TX = "0x" + "ab".repeat(32)

function receiveTx(overrides: Partial<TokenTransaction["token"]> = {}): TokenTransaction {
  return {
    action: "receive",
    status: "success",
    timestamp: 0,
    txHash: TX,
    token: {
      address: TOKEN,
      name: "DAI",
      symbol: "DAI",
      decimals: 6,
      logo: "",
      amount: 1,
      price: 1,
      ...overrides,
    },
  }
}

const requestContent: AztecPaymentRequestContent = {
  kind: "request",
  requestId: "req-1",
  requesterTag: "alice",
  amountAtomic: "1000000",
  token: "0x00000000000000000000000000000000000000000000000000000000deadbeef",
  tokenSymbol: "DAI",
  decimals: 6,
  networkId: "aztec-sandbox",
}

describe("RequestReceiver", () => {
  it("inserts an incoming request and reports accepted", async () => {
    const store = new FakeStore()
    const result = await new RequestReceiver(store).process({ content: requestContent })
    expect(result).toEqual({ status: "accepted", kind: "request" })
    expect(store.added[0].requesterTag).toBe("alice")
    expect(store.added[0].tokenAddress).toBe(requestContent.token)
  })

  it("reports duplicate when the request already exists", async () => {
    const store = new FakeStore()
    store.insertResult = false
    const result = await new RequestReceiver(store).process({ content: requestContent })
    expect(result).toEqual({ status: "duplicate" })
  })

  it("applies a declined signal", async () => {
    const store = new FakeStore()
    const result = await new RequestReceiver(store).process({
      content: { kind: "request-declined", requestId: "req-1", networkId: "aztec-sandbox" },
    })
    expect(result).toEqual({ status: "accepted", kind: "request-declined" })
    expect(store.declined).toHaveLength(1)
  })

  it("applies an accepted signal (pot-invite join)", async () => {
    const store = new FakeStore()
    const result = await new RequestReceiver(store).process({
      content: { kind: "request-accepted", requestId: "req-1", networkId: "aztec-sandbox" },
    })
    expect(result).toEqual({ status: "accepted", kind: "request-accepted" })
    expect(store.applies[0].status).toBe("accepted")
    expect(store.applies[0].patch).toBeUndefined()
  })

  it("lands the joiner's signing pubkey on the accept flip", async () => {
    const store = new FakeStore()
    const signingPubkey = "0x" + "ab".repeat(64)
    await new RequestReceiver(store).process({
      content: {
        kind: "request-accepted",
        requestId: "req-1",
        networkId: "aztec-sandbox",
        signingPubkey,
      },
    })
    expect(store.applies[0]).toEqual({
      requestId: "req-1",
      status: "accepted",
      txHash: undefined,
      patch: { signingPubkey },
    })
  })

  it("creates an accepted row for an invite-link join, binding-gated on the joiner's tag", async () => {
    const store = new FakeStore()
    const joins: unknown[] = []
    store.addLinkJoin = async (input) => {
      joins.push(input)
      return { inserted: true }
    }
    const signingPubkey = "0x" + "ab".repeat(64)
    const binding: RequestTagBindingResolver = {
      resolveXmtpBinding: async (tag) => (tag === "carol" ? "0xCarol" : null),
    }
    const content = {
      kind: "request-accepted" as const,
      requestId: "pot-invite-d1-carol",
      networkId: "aztec-sandbox",
      signingPubkey,
      joinerTag: "carol",
    }
    const receiver = new RequestReceiver(store, undefined, binding)
    expect(await receiver.process({ content, senderXmtpAddresses: ["0xcarol"] })).toEqual({
      status: "accepted",
      kind: "request-accepted",
    })
    expect(joins).toEqual([
      {
        requestId: "pot-invite-d1-carol",
        joinerTag: "carol",
        networkId: "aztec-sandbox",
        signingPubkey,
        potKind: "pot",
      },
    ])
    expect(store.applies).toHaveLength(0)
    // A peer that does not own the joiner tag is dropped.
    expect(await receiver.process({ content, senderXmtpAddresses: ["0xMallory"] })).toEqual({
      status: "ignored",
      reason: "sender-binding-mismatch",
    })
    // With a row already present the accept is an ordinary flip (contact invite path).
    store.rows["pot-invite-d1-carol"] = { contactTag: "carol", direction: "outgoing" }
    await receiver.process({ content, senderXmtpAddresses: ["0xcarol"] })
    expect(store.applies[0]).toMatchObject({ status: "accepted", patch: { signingPubkey } })
    expect(joins).toHaveLength(1)
  })

  it("stores the invite's payout mode on the incoming row", async () => {
    const store = new FakeStore()
    await new RequestReceiver(store).process({
      content: { ...requestContent, invite: "split-pot", potMode: "creator-only" },
    })
    expect(store.added[0].potMode).toBe("creator-only")
  })

  describe("pot-signature routing", () => {
    const content: AztecPaymentRequestContent = {
      kind: "pot-signature",
      requestId: "pot-sig-1",
      potAddress: "0x" + "11".repeat(32),
      networkId: "aztec-sandbox",
      proposalHash: "0x" + "22".repeat(32),
      proposal: {
        action: "close",
        salt: "0x" + "33".repeat(32),
        validUntil: 1_790_000_000,
        legs: [],
        shares: ["1", "2"],
        debits: ["0", "0"],
      },
      memberIndex: 1,
      senderTag: "bob",
      signature: "0x" + "ab".repeat(64),
    }

    it("ignores pot signatures when no ingest is wired", async () => {
      const result = await new RequestReceiver(new FakeStore()).process({ content })
      expect(result).toEqual({ status: "ignored", reason: "pot-signatures-unavailable" })
    })

    it("hands pot signatures to the ingest with the DM peer's inbox addresses", async () => {
      const calls: unknown[] = []
      const ingest = {
        ingest: async (c: unknown, peer: unknown) => {
          calls.push([c, peer])
          return { status: "accepted", kind: "pot-signature" } as const
        },
      }
      const result = await new RequestReceiver(
        new FakeStore(),
        undefined,
        undefined,
        undefined,
        ingest,
      ).process({ content, senderXmtpAddresses: ["0xpeer"] })
      expect(result).toEqual({ status: "accepted", kind: "pot-signature" })
      expect(calls).toEqual([[content, ["0xpeer"]]])
    })

    it("routes pot-join attestations to their own ingest, and ignores them without one", async () => {
      const join: AztecPaymentRequestContent = {
        kind: "pot-join",
        requestId: "pot-join-1",
        potAddress: "0x" + "11".repeat(32),
        networkId: "aztec-sandbox",
        memberIndex: 1,
        member: "0x" + "22".repeat(32),
        l1Account: "0x" + "33".repeat(20),
        senderTag: "bob",
        signature: "0x" + "ab".repeat(64),
      }
      expect(await new RequestReceiver(new FakeStore()).process({ content: join })).toEqual({
        status: "ignored",
        reason: "pot-joins-unavailable",
      })
      const calls: unknown[] = []
      const joins = {
        ingest: async (c: unknown) => {
          calls.push(c)
          return { status: "accepted", kind: "pot-join" } as const
        },
      }
      const receiver = new RequestReceiver(
        new FakeStore(),
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        joins,
      )
      expect(await receiver.process({ content: join })).toEqual({
        status: "accepted",
        kind: "pot-join",
      })
      expect(calls).toEqual([join])
    })
  })

  it("defers on a store-write throw", async () => {
    const store = new FakeStore()
    store.throwOnAdd = true
    const result = await new RequestReceiver(store).process({ content: requestContent })
    expect(result).toEqual({ status: "deferred", reason: "store-write-failure" })
  })

  describe("sender binding check", () => {
    const noopLogger = { warn: () => undefined }

    function bindingOf(map: Record<string, string | null>): RequestTagBindingResolver {
      return { resolveXmtpBinding: async (tag) => map[tag] ?? null }
    }

    it("skips a request whose claimed requesterTag is not bound to the DM peer", async () => {
      const store = new FakeStore()
      const receiver = new RequestReceiver(store, noopLogger, bindingOf({ alice: "0xalice" }))
      const result = await receiver.process({
        content: requestContent,
        senderXmtpAddresses: ["0xmallory"],
      })
      expect(result).toEqual({ status: "ignored", reason: "sender-binding-mismatch" })
      expect(store.added).toHaveLength(0)
    })

    it("skips a request whose tag has no published binding", async () => {
      const store = new FakeStore()
      const receiver = new RequestReceiver(store, noopLogger, bindingOf({}))
      const result = await receiver.process({
        content: requestContent,
        senderXmtpAddresses: ["0xmallory"],
      })
      expect(result).toEqual({ status: "ignored", reason: "sender-binding-mismatch" })
      expect(store.added).toHaveLength(0)
    })

    it("skips a request when the DM peer is unresolvable", async () => {
      const store = new FakeStore()
      const receiver = new RequestReceiver(store, noopLogger, bindingOf({ alice: "0xalice" }))
      const result = await receiver.process({ content: requestContent, senderXmtpAddresses: [] })
      expect(result).toEqual({ status: "ignored", reason: "sender-binding-mismatch" })
      expect(store.added).toHaveLength(0)
    })

    it("accepts a request whose binding matches the peer, case-insensitively", async () => {
      const store = new FakeStore()
      const receiver = new RequestReceiver(store, noopLogger, bindingOf({ alice: "0xAlice" }))
      const result = await receiver.process({
        content: requestContent,
        senderXmtpAddresses: ["0xALICE"],
      })
      expect(result).toEqual({ status: "accepted", kind: "request" })
      expect(store.added).toHaveLength(1)
    })

    it("defers on a binding-resolver transport failure, never accepts", async () => {
      const store = new FakeStore()
      const binding: RequestTagBindingResolver = {
        resolveXmtpBinding: async () => {
          throw new Error("registry gateway down")
        },
      }
      const receiver = new RequestReceiver(store, noopLogger, binding)
      const result = await receiver.process({
        content: requestContent,
        senderXmtpAddresses: ["0xalice"],
      })
      expect(result).toEqual({ status: "deferred", reason: "binding-resolver-unavailable" })
      expect(store.added).toHaveLength(0)
    })

    it("skips a declined flip from a peer not bound to the row's contactTag", async () => {
      const store = new FakeStore()
      store.rows["req-1"] = { contactTag: "alice", direction: "outgoing" }
      const receiver = new RequestReceiver(store, noopLogger, bindingOf({ alice: "0xalice" }))
      const result = await receiver.process({
        content: { kind: "request-declined", requestId: "req-1", networkId: "aztec-sandbox" },
        senderXmtpAddresses: ["0xmallory"],
      })
      expect(result).toEqual({ status: "ignored", reason: "sender-binding-mismatch" })
      expect(store.declined).toHaveLength(0)
    })

    it("ignores a flip with no matching row without resolving the binding", async () => {
      const store = new FakeStore()
      let resolved = 0
      const binding: RequestTagBindingResolver = {
        resolveXmtpBinding: async () => {
          resolved += 1
          return "0xalice"
        },
      }
      const receiver = new RequestReceiver(store, noopLogger, binding)
      const result = await receiver.process({
        content: { kind: "request-declined", requestId: "unknown", networkId: "aztec-sandbox" },
        senderXmtpAddresses: ["0xalice"],
      })
      expect(result).toEqual({ status: "ignored", reason: "no-matching-request" })
      expect(resolved).toBe(0)
      expect(store.declined).toHaveLength(0)
    })
  })

  describe("sender policy", () => {
    const policyOf = (admitted: string[]): RequestSenderPolicy => ({
      admitsRequester: async (tag) => admitted.includes(tag),
    })

    it("skips a refused requester before the binding is resolved", async () => {
      const store = new FakeStore()
      let resolved = 0
      const binding: RequestTagBindingResolver = {
        resolveXmtpBinding: async () => {
          resolved += 1
          return "0xalice"
        },
      }
      const receiver = new RequestReceiver(store, undefined, binding, policyOf([]))
      const result = await receiver.process({
        content: requestContent,
        senderXmtpAddresses: ["0xalice"],
      })
      expect(result).toEqual({ status: "ignored", reason: "sender-not-admitted" })
      expect(resolved).toBe(0)
      expect(store.added).toHaveLength(0)
    })

    it("stores an admitted requester", async () => {
      const store = new FakeStore()
      const receiver = new RequestReceiver(store, undefined, undefined, policyOf(["alice"]))
      const result = await receiver.process({ content: requestContent })
      expect(result).toEqual({ status: "accepted", kind: "request" })
      expect(store.added).toHaveLength(1)
    })

    it("admits when the policy throws, so a broken contact read never holds the inbox", async () => {
      const store = new FakeStore()
      const warnings: string[] = []
      const receiver = new RequestReceiver(
        store,
        { warn: (message) => warnings.push(message) },
        undefined,
        {
          admitsRequester: async () => {
            throw new Error("contacts unreadable")
          },
        },
      )
      const result = await receiver.process({ content: requestContent })
      expect(result).toEqual({ status: "accepted", kind: "request" })
      expect(warnings).toHaveLength(1)
    })

    it("does not gate a declined signal", async () => {
      const store = new FakeStore()
      const receiver = new RequestReceiver(store, undefined, undefined, policyOf([]))
      const result = await receiver.process({
        content: { kind: "request-declined", requestId: "req-1", networkId: "aztec-sandbox" },
      })
      expect(result).toEqual({ status: "accepted", kind: "request-declined" })
    })
  })

  describe("fulfillmentSatisfiesRequest", () => {
    const tx = receiveTx()

    it("matches token addresses, skipping the check when the row has none", () => {
      expect(fulfillmentSatisfiesRequest({ amountAtomic: "1000000", tokenDecimals: 6 }, tx)).toBe(
        true,
      )
      expect(
        fulfillmentSatisfiesRequest(
          { amountAtomic: "1000000", tokenDecimals: 6, tokenAddress: "0x" + "11".repeat(32) },
          tx,
        ),
      ).toBe(false)
    })

    it('treats amountAtomic "0" as any-amount', () => {
      expect(fulfillmentSatisfiesRequest({ amountAtomic: "0", tokenDecimals: 6 }, tx)).toBe(true)
    })

    it("falls back to the display amount when atomic fields are absent", () => {
      expect(fulfillmentSatisfiesRequest({ amount: 2 }, tx)).toBe(false)
      expect(fulfillmentSatisfiesRequest({ amount: 1 }, tx)).toBe(true)
    })

    it("tolerates float drift just below the exact-amount boundary", () => {
      expect(
        fulfillmentSatisfiesRequest(
          { amountAtomic: "1000000", tokenDecimals: 6, tokenAddress: TOKEN },
          receiveTx({ amount: 0.9999999999999999 }),
        ),
      ).toBe(true)
    })

    it("compares raw base units when both sides carry them — an inflated display cannot mask dust", () => {
      // A payer asserting decimals:0 makes 1 base unit display as 1.0 whole token.
      const dust: TokenTransaction = { ...receiveTx({ amount: 1, decimals: 0 }), amountAtomic: "1" }
      expect(fulfillmentSatisfiesRequest({ amountAtomic: "1000000", tokenDecimals: 6 }, dust)).toBe(
        false,
      )
      const exact: TokenTransaction = { ...receiveTx(), amountAtomic: "1000000" }
      expect(
        fulfillmentSatisfiesRequest({ amountAtomic: "1000000", tokenDecimals: 6 }, exact),
      ).toBe(true)
    })
  })
})

describe("RequestReceiver — the joiner's stated account address", () => {
  const JOINER_ADDRESS = "0x" + "1c".repeat(32)
  const SIGNING_PUBKEY = "0x" + "ab".repeat(64)

  /** `joinerL2Address` is an optional wire field; tests set it structurally. */
  const accepted = (extras: Record<string, unknown>): AztecPaymentRequestContent =>
    ({
      kind: "request-accepted",
      requestId: "req-1",
      networkId: "aztec-sandbox",
      signingPubkey: SIGNING_PUBKEY,
      ...extras,
    } as AztecPaymentRequestContent)

  it("patches the address onto an existing invite row", async () => {
    const store = new FakeStore()
    store.rows["req-1"] = { contactTag: "carol", direction: "outgoing" }
    await new RequestReceiver(store).process({
      content: accepted({ joinerL2Address: JOINER_ADDRESS }),
    })
    expect(store.applies[0].patch).toEqual({
      signingPubkey: SIGNING_PUBKEY,
      joinerL2Address: JOINER_ADDRESS,
    })
  })

  it("carries the address onto an invite-link join row", async () => {
    const store = new FakeStore()
    const joins: { joinerL2Address?: string }[] = []
    store.addLinkJoin = async (input) => {
      joins.push(input)
      return { inserted: true }
    }
    await new RequestReceiver(store).process({
      content: accepted({ joinerTag: "carol", joinerL2Address: JOINER_ADDRESS }),
    })
    expect(joins[0].joinerL2Address).toBe(JOINER_ADDRESS)
  })

  it("drops only the address when it is malformed, never the join", async () => {
    // The last entry is well-formed hex that sits above the BN254 field modulus.
    const malformed = [
      "not-an-address",
      "0x1234",
      JOINER_ADDRESS.slice(0, -2),
      42,
      null,
      "0x" + "ff".repeat(32),
    ]
    for (const bad of malformed) {
      const store = new FakeStore()
      const joins: { joinerTag: string; joinerL2Address?: string }[] = []
      store.addLinkJoin = async (input) => {
        joins.push(input)
        return { inserted: true }
      }
      const status = await new RequestReceiver(store).process({
        content: accepted({ joinerTag: "carol", joinerL2Address: bad }),
      })
      expect(status).toEqual({ status: "accepted", kind: "request-accepted" })
      expect(joins[0]).toMatchObject({ joinerTag: "carol" })
      expect(joins[0].joinerL2Address).toBeUndefined()
    }
  })

  it("stays behind the sender-binding gate", async () => {
    const store = new FakeStore()
    const joins: unknown[] = []
    store.addLinkJoin = async (input) => {
      joins.push(input)
      return { inserted: true }
    }
    const binding: RequestTagBindingResolver = {
      resolveXmtpBinding: async () => "0xCarol",
    }
    const status = await new RequestReceiver(store, undefined, binding).process({
      content: accepted({ joinerTag: "carol", joinerL2Address: JOINER_ADDRESS }),
      senderXmtpAddresses: ["0xMallory"],
    })
    expect(status).toEqual({ status: "ignored", reason: "sender-binding-mismatch" })
    expect(joins).toHaveLength(0)
  })

  it("still patches the address when no signing pubkey rides along", async () => {
    const store = new FakeStore()
    store.rows["req-1"] = { contactTag: "carol", direction: "outgoing" }
    await new RequestReceiver(store).process({
      content: accepted({ signingPubkey: undefined, joinerL2Address: JOINER_ADDRESS }),
    })
    expect(store.applies[0].patch).toEqual({ joinerL2Address: JOINER_ADDRESS })
  })
})

describe("RequestReceiver — a group roster re-announcement", () => {
  const announce = (requesterTag: string, link: string): AztecPaymentRequestContent => ({
    ...requestContent,
    requestId: "pot-link-1700000000-ab12cd",
    requesterTag,
    amountAtomic: "0",
    potKind: "group",
    link,
  })

  async function memoryRequests(): Promise<Requests> {
    const payments = memoryStore({ rows: [], deposits: [], loaded: true, failed: false })
    const store = createRequests({ db: openDatabase(memoryBackend()), payments: payments.readonly })
    await store.ready
    return store
  }

  async function receiverOver(store: Requests) {
    const writes: RequestStoreWrites = {
      findById: async (id) => (await store.get(id)) ?? null,
      addIncomingRequest: (input) => store.addIfAbsent(incomingRequestToRow(input)),
      decline: (id) => store.decline(id),
      accept: (id, patch) => store.accept(id, patch),
      replaceGroupLink: (id, tag, link) => store.replaceGroupLink(id, tag, link),
    }
    return new RequestReceiver(writes)
  }

  it("replaces the stored roster link with the newer one", async () => {
    const store = await memoryRequests()
    const receiver = await receiverOver(store)
    expect(await receiver.process({ content: announce("alice", "https://w/g#v1") })).toEqual({
      status: "accepted",
      kind: "request",
    })
    expect(await receiver.process({ content: announce("alice", "https://w/g#v2") })).toEqual({
      status: "accepted",
      kind: "request",
    })
    expect((await store.get("pot-link-1700000000-ab12cd"))?.link).toBe("https://w/g#v2")
    expect(await receiver.process({ content: announce("alice", "https://w/g#v2") })).toEqual({
      status: "duplicate",
    })
  })

  it("never lets another requester rewrite the roster", async () => {
    const store = await memoryRequests()
    const receiver = await receiverOver(store)
    await receiver.process({ content: announce("alice", "https://w/g#v1") })
    expect(await receiver.process({ content: announce("mallory", "https://w/g#evil") })).toEqual({
      status: "duplicate",
    })
    expect((await store.get("pot-link-1700000000-ab12cd"))?.link).toBe("https://w/g#v1")
  })
})

describe("RequestReceiver — this wallet's own messages from its other device", () => {
  // Alice's second device reads the copies of what her first device sent bob.
  const ME = { inboxId: "inbox-alice", tag: "alice", l2Address: "0xalice" }
  const own: OwnInboxResolver = { resolveOwnInbox: async () => ME }
  const BOB = ["0xbob"]
  const invite = {
    ...requestContent,
    requestId: "pot-invite-1700000000000-abc123-bob",
    amountAtomic: "0",
    invite: "split-pot",
    potKind: "group" as const,
    potName: "Ski trip",
    note: "Group\u202e invite",
    link: "https://wallet.test/groups#g1.1700000000000-abc123..alice::~bob::",
  }

  /** Every gate the peer path runs, observable. */
  function gated() {
    const store = new FakeStore()
    const own: IncomingRequestInput[] = []
    let result: { inserted: boolean } | null = { inserted: true }
    store.recordOwnRequest = async (input) => (own.push(input), result)
    const lookups: string[] = []
    const policy: string[] = []
    const binding: RequestTagBindingResolver = {
      resolveXmtpBinding: async (tag) => (lookups.push(tag), tag === "bob" ? "0xbob" : "0xalice"),
    }
    const senders: RequestSenderPolicy = {
      admitsRequester: async (tag) => (policy.push(tag), false),
    }
    return {
      store,
      own,
      lookups,
      policy,
      binding,
      senders,
      setResult: (next: { inserted: boolean } | null) => (result = next),
    }
  }

  const receiverFor = (g: ReturnType<typeof gated>, resolver: OwnInboxResolver | undefined = own) =>
    new RequestReceiver(
      g.store,
      undefined,
      g.binding,
      g.senders,
      undefined,
      undefined,
      undefined,
      undefined,
      resolver,
    )

  it("hands its own request to recordOwnRequest, sanitized, past the sender policy and binding", async () => {
    const g = gated()
    const receiver = receiverFor(g)
    expect(
      await receiver.process({
        content: invite,
        senderXmtpAddresses: BOB,
        senderInboxId: ME.inboxId,
      }),
    ).toEqual({ status: "accepted", kind: "request" })
    expect(g.policy).toEqual([])
    expect(g.lookups).toEqual([])
    expect(g.store.added).toEqual([])
    expect(g.own[0]).toMatchObject({
      requestId: invite.requestId,
      requesterTag: "alice",
      invite: "split-pot",
      potKind: "group",
      potName: "Ski trip",
      link: invite.link,
      note: "Group invite",
    })

    g.setResult({ inserted: false })
    expect(
      await receiver.process({
        content: invite,
        senderXmtpAddresses: BOB,
        senderInboxId: ME.inboxId,
      }),
    ).toEqual({ status: "duplicate" })
    g.setResult(null)
    expect(
      await receiver.process({
        content: invite,
        senderXmtpAddresses: BOB,
        senderInboxId: ME.inboxId,
      }),
    ).toEqual({ status: "ignored", reason: "own-message" })
  })

  it("ignores its own request when the store has no port for it", async () => {
    const store = new FakeStore()
    expect(
      await new RequestReceiver(
        store,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        own,
      ).process({ content: invite, senderXmtpAddresses: BOB, senderInboxId: ME.inboxId }),
    ).toEqual({ status: "ignored", reason: "own-message" })
    expect(store.added).toEqual([])
  })

  it("takes the peer path for its own tag from another inbox, or another tag from its own inbox", async () => {
    const g = gated()
    const receiver = receiverFor(g)
    expect(
      await receiver.process({
        content: invite,
        senderXmtpAddresses: BOB,
        senderInboxId: "inbox-bob",
      }),
    ).toEqual({ status: "ignored", reason: "sender-not-admitted" })
    expect(
      await receiver.process({
        content: { ...invite, requesterTag: "carol" },
        senderXmtpAddresses: BOB,
        senderInboxId: ME.inboxId,
      }),
    ).toEqual({ status: "ignored", reason: "sender-not-admitted" })
    expect(g.policy).toEqual(["alice", "carol"])
    expect(g.own).toEqual([])
  })

  it("takes the peer path when the own inbox is unknown, locked, or its resolver throws", async () => {
    for (const resolver of [
      { resolveOwnInbox: async () => ({ ...ME, inboxId: "inbox-other-account" }) },
      { resolveOwnInbox: async () => null },
      {
        resolveOwnInbox: async () => {
          throw new Error("locked")
        },
      },
    ]) {
      const g = gated()
      g.senders.admitsRequester = async () => true
      expect(
        await receiverFor(g, resolver).process({
          content: invite,
          senderXmtpAddresses: BOB,
          senderInboxId: ME.inboxId,
        }),
      ).toEqual({ status: "ignored", reason: "sender-binding-mismatch" })
      expect(g.own).toEqual([])
    }
  })

  it("passes itself to the ingests only when the sender inbox is its own", async () => {
    const seen: unknown[] = []
    const ingest = {
      ingest: async (_c: unknown, _p: unknown, self?: unknown) => (
        seen.push(self), { status: "accepted", kind: "pot-signature" } as const
      ),
    }
    const receiver = new RequestReceiver(
      new FakeStore(),
      undefined,
      undefined,
      undefined,
      ingest,
      ingest,
      ingest,
      ingest,
      own,
    )
    const kinds = [
      { kind: "pot-signature" },
      { kind: "pot-join" },
      { kind: "pot-payout-ticket" },
      { kind: "pot-paid" },
      { kind: "group-expense" },
    ]
    for (const content of kinds) {
      await receiver.process({
        content: content as never,
        senderXmtpAddresses: BOB,
        senderInboxId: ME.inboxId,
      })
      await receiver.process({
        content: content as never,
        senderXmtpAddresses: BOB,
        senderInboxId: "inbox-bob",
      })
      await receiver.process({ content: content as never, senderXmtpAddresses: BOB })
    }
    const mine = { tag: "alice", l2Address: "0xalice" }
    expect(seen).toEqual(kinds.flatMap(() => [mine, undefined, undefined]))
  })

  it("never records its own invite-link join as a joiner on its other device", async () => {
    const g = gated()
    const joins: unknown[] = []
    g.store.addLinkJoin = async (input) => (joins.push(input), { inserted: true })
    const join = {
      kind: "request-accepted" as const,
      requestId: "pot-invite-1700000000000-abc123-alice",
      networkId: "aztec-sandbox",
      signingPubkey: "0x" + "ab".repeat(64),
      joinerTag: "alice",
    }
    expect(
      await receiverFor(g).process({
        content: join,
        senderXmtpAddresses: ["0xcarol"],
        senderInboxId: ME.inboxId,
      }),
    ).toEqual({ status: "ignored", reason: "no-matching-request" })
    expect(joins).toEqual([])
    expect(g.store.applies).toEqual([])
  })

  it("still flips its own copy of an invite it accepted on the other device", async () => {
    const g = gated()
    g.store.addLinkJoin = async () => ({ inserted: true })
    g.store.rows["pot-invite-1700000000000-abc123-alice"] = {
      contactTag: "bob",
      direction: "incoming",
    }
    expect(
      await receiverFor(g).process({
        content: {
          kind: "request-accepted",
          requestId: "pot-invite-1700000000000-abc123-alice",
          networkId: "aztec-sandbox",
          joinerTag: "alice",
        },
        senderXmtpAddresses: BOB,
        senderInboxId: ME.inboxId,
      }),
    ).toEqual({ status: "accepted", kind: "request-accepted" })
    expect(g.store.applies[0]).toMatchObject({ status: "accepted" })
    expect(g.lookups).toEqual(["bob"])
  })
})
