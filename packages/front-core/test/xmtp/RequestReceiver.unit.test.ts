import { describe, it, expect } from "vitest"
import type { AztecPaymentRequestContent } from "@obsidion/sdk"

import { RequestReceiver, fulfillmentSatisfiesRequest } from "../../src/xmtp/RequestReceiver"
import type { TransactionStorage } from "../../src/core/storages/TransactionStorage"
import type { TokenTransaction } from "../../src/types/transactions"
import type {
  IncomingRequestInput,
  RequestStoreWrites,
  RequestTagBindingResolver,
  RequestTerminalStatus,
  StoredRequestView,
} from "../../src/xmtp/requestReceiverTypes"

interface ApplyCall {
  requestId: string
  status: RequestTerminalStatus
  txHash?: string
  patch?: { signingPubkey?: string; joinerL2Address?: string }
}

class FakeStore implements RequestStoreWrites {
  addLinkJoin?: RequestStoreWrites["addLinkJoin"]
  added: IncomingRequestInput[] = []
  applies: ApplyCall[] = []
  claims: { requestId: string; txHash: string }[] = []
  insertResult = true
  applyResult = true
  throwOnAdd = false
  rows: Record<string, StoredRequestView> = {}

  async findById(requestId: string): Promise<StoredRequestView | null> {
    return this.rows[requestId] ?? null
  }

  async recordFulfillmentClaim(requestId: string, txHash: string): Promise<void> {
    this.claims.push({ requestId, txHash })
  }

  async addIncomingRequest(input: IncomingRequestInput): Promise<{ inserted: boolean }> {
    if (this.throwOnAdd) throw new Error("storage down")
    this.added.push(input)
    return { inserted: this.insertResult }
  }

  async applyStatus(
    requestId: string,
    status: RequestTerminalStatus,
    txHash?: string,
    patch?: { signingPubkey?: string; joinerL2Address?: string },
  ): Promise<{ applied: boolean }> {
    this.applies.push({ requestId, status, txHash, ...(patch ? { patch } : {}) })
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

  it("applies a fulfilled signal with the tx hash", async () => {
    const store = new FakeStore()
    store.rows["req-1"] = { contactTag: "alice", direction: "outgoing" }
    const result = await new RequestReceiver(store).process({
      content: {
        kind: "request-fulfilled",
        requestId: "req-1",
        fulfillmentTxHash: "0x" + "ab".repeat(32),
        networkId: "aztec-sandbox",
      },
    })
    expect(result).toEqual({ status: "accepted", kind: "request-fulfilled" })
    expect(store.applies[0]).toEqual({
      requestId: "req-1",
      status: "fulfilled",
      txHash: "0x" + "ab".repeat(32),
    })
  })

  it("ignores a fulfilled signal with no matching row", async () => {
    const store = new FakeStore()
    store.applyResult = false
    const result = await new RequestReceiver(store).process({
      content: {
        kind: "request-fulfilled",
        requestId: "unknown",
        fulfillmentTxHash: "0x" + "cd".repeat(32),
        networkId: "aztec-sandbox",
      },
    })
    expect(result).toEqual({ status: "ignored", reason: "no-matching-request" })
  })

  it("applies a declined signal", async () => {
    const store = new FakeStore()
    const result = await new RequestReceiver(store).process({
      content: { kind: "request-declined", requestId: "req-1", networkId: "aztec-sandbox" },
    })
    expect(result).toEqual({ status: "accepted", kind: "request-declined" })
    expect(store.applies[0].status).toBe("declined")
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
    expect(await receiver.process({ content, senderXmtpAddress: "0xcarol" })).toEqual({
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
    expect(await receiver.process({ content, senderXmtpAddress: "0xMallory" })).toEqual({
      status: "ignored",
      reason: "sender-binding-mismatch",
    })
    // With a row already present the accept is an ordinary flip (contact invite path).
    store.rows["pot-invite-d1-carol"] = { contactTag: "carol", direction: "outgoing" }
    await receiver.process({ content, senderXmtpAddress: "0xcarol" })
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
      amountsAtomic: ["1", "2"],
      memberIndex: 1,
      senderTag: "bob",
      signature: "0x" + "ab".repeat(64),
    }

    it("ignores pot signatures when no ingest is wired", async () => {
      const result = await new RequestReceiver(new FakeStore()).process({ content })
      expect(result).toEqual({ status: "ignored", reason: "pot-signatures-unavailable" })
    })

    it("hands pot signatures to the ingest with the DM peer", async () => {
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
      ).process({ content, senderXmtpAddress: "0xpeer" })
      expect(result).toEqual({ status: "accepted", kind: "pot-signature" })
      expect(calls).toEqual([[content, "0xpeer"]])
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
        senderXmtpAddress: "0xmallory",
      })
      expect(result).toEqual({ status: "ignored", reason: "sender-binding-mismatch" })
      expect(store.added).toHaveLength(0)
    })

    it("skips a request whose tag has no published binding", async () => {
      const store = new FakeStore()
      const receiver = new RequestReceiver(store, noopLogger, bindingOf({}))
      const result = await receiver.process({
        content: requestContent,
        senderXmtpAddress: "0xmallory",
      })
      expect(result).toEqual({ status: "ignored", reason: "sender-binding-mismatch" })
      expect(store.added).toHaveLength(0)
    })

    it("skips a request when the DM peer is unresolvable", async () => {
      const store = new FakeStore()
      const receiver = new RequestReceiver(store, noopLogger, bindingOf({ alice: "0xalice" }))
      const result = await receiver.process({ content: requestContent, senderXmtpAddress: null })
      expect(result).toEqual({ status: "ignored", reason: "sender-binding-mismatch" })
      expect(store.added).toHaveLength(0)
    })

    it("accepts a request whose binding matches the peer, case-insensitively", async () => {
      const store = new FakeStore()
      const receiver = new RequestReceiver(store, noopLogger, bindingOf({ alice: "0xAlice" }))
      const result = await receiver.process({
        content: requestContent,
        senderXmtpAddress: "0xALICE",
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
        senderXmtpAddress: "0xalice",
      })
      expect(result).toEqual({ status: "deferred", reason: "binding-resolver-unavailable" })
      expect(store.added).toHaveLength(0)
    })

    it("skips a fulfilled flip from a peer not bound to the row's contactTag", async () => {
      const store = new FakeStore()
      store.rows["req-1"] = { contactTag: "alice", direction: "outgoing" }
      const receiver = new RequestReceiver(store, noopLogger, bindingOf({ alice: "0xalice" }))
      const result = await receiver.process({
        content: {
          kind: "request-fulfilled",
          requestId: "req-1",
          fulfillmentTxHash: "0x" + "ab".repeat(32),
          networkId: "aztec-sandbox",
        },
        senderXmtpAddress: "0xmallory",
      })
      expect(result).toEqual({ status: "ignored", reason: "sender-binding-mismatch" })
      expect(store.applies).toHaveLength(0)
    })

    it("skips a declined flip from a peer not bound to the row's contactTag", async () => {
      const store = new FakeStore()
      store.rows["req-1"] = { contactTag: "alice", direction: "outgoing" }
      const receiver = new RequestReceiver(store, noopLogger, bindingOf({ alice: "0xalice" }))
      const result = await receiver.process({
        content: { kind: "request-declined", requestId: "req-1", networkId: "aztec-sandbox" },
        senderXmtpAddress: "0xmallory",
      })
      expect(result).toEqual({ status: "ignored", reason: "sender-binding-mismatch" })
      expect(store.applies).toHaveLength(0)
    })

    it("flips a fulfilled row when the peer matches the row's binding", async () => {
      const store = new FakeStore()
      store.rows["req-1"] = { contactTag: "alice", direction: "outgoing" }
      const receiver = new RequestReceiver(store, noopLogger, bindingOf({ alice: "0xalice" }))
      const result = await receiver.process({
        content: {
          kind: "request-fulfilled",
          requestId: "req-1",
          fulfillmentTxHash: "0x" + "ab".repeat(32),
          networkId: "aztec-sandbox",
        },
        senderXmtpAddress: "0xALICE",
      })
      expect(result).toEqual({ status: "accepted", kind: "request-fulfilled" })
      expect(store.applies).toHaveLength(1)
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
        senderXmtpAddress: "0xalice",
      })
      expect(result).toEqual({ status: "ignored", reason: "no-matching-request" })
      expect(resolved).toBe(0)
      expect(store.applies).toHaveLength(0)
    })
  })

  describe("verification-gated fulfilment", () => {
    const noopLogger = { warn: () => undefined }

    const fulfilledContent = {
      kind: "request-fulfilled",
      requestId: "req-1",
      fulfillmentTxHash: TX,
      networkId: "aztec-sandbox",
    } as const

    const matchingTx = receiveTx()

    function outgoingRow(overrides: Partial<StoredRequestView> = {}): StoredRequestView {
      return {
        contactTag: "alice",
        direction: "outgoing",
        amount: 1,
        amountAtomic: "1000000",
        tokenDecimals: 6,
        tokenAddress: TOKEN,
        ...overrides,
      }
    }

    function txReads(opts: {
      tx?: TokenTransaction | null
      throws?: boolean
    }): Pick<TransactionStorage, "findByTxHash"> {
      return {
        findByTxHash: async () => {
          if (opts.throws) throw new Error("tx store down")
          return opts.tx ?? null
        },
      }
    }

    function bindingOf(map: Record<string, string | null>): RequestTagBindingResolver {
      return { resolveXmtpBinding: async (tag) => map[tag] ?? null }
    }

    it("flips the row when the cited tx is verified and satisfies the request", async () => {
      const store = new FakeStore()
      store.rows["req-1"] = outgoingRow()
      const receiver = new RequestReceiver(
        store,
        noopLogger,
        undefined,
        txReads({ tx: matchingTx }),
      )
      const result = await receiver.process({ content: fulfilledContent })
      expect(result).toEqual({ status: "accepted", kind: "request-fulfilled" })
      expect(store.applies[0]).toEqual({ requestId: "req-1", status: "fulfilled", txHash: TX })
      expect(store.claims).toHaveLength(0)
    })

    it("records a claim (no flip) when the tx is not verified yet", async () => {
      const store = new FakeStore()
      store.rows["req-1"] = outgoingRow()
      const receiver = new RequestReceiver(store, noopLogger, undefined, txReads({ tx: null }))
      const result = await receiver.process({ content: fulfilledContent })
      expect(result).toEqual({ status: "accepted", kind: "request-fulfilled" })
      expect(store.applies).toHaveLength(0)
      expect(store.claims[0]).toEqual({ requestId: "req-1", txHash: TX })
    })

    it("treats a non-receive row with the cited hash as unverified (claim only)", async () => {
      const store = new FakeStore()
      store.rows["req-1"] = outgoingRow()
      const receiver = new RequestReceiver(
        store,
        noopLogger,
        undefined,
        txReads({ tx: { ...receiveTx(), action: "send" } }),
      )
      const result = await receiver.process({ content: fulfilledContent })
      expect(result).toEqual({ status: "accepted", kind: "request-fulfilled" })
      expect(store.applies).toHaveLength(0)
      expect(store.claims).toHaveLength(1)
    })

    it("ignores when the verified tx amount is below the requested amount", async () => {
      const store = new FakeStore()
      store.rows["req-1"] = outgoingRow()
      const receiver = new RequestReceiver(
        store,
        noopLogger,
        undefined,
        txReads({ tx: receiveTx({ amount: 0.5 }) }),
      )
      const result = await receiver.process({ content: fulfilledContent })
      expect(result).toEqual({ status: "ignored", reason: "fulfillment-mismatch" })
      expect(store.applies).toHaveLength(0)
      expect(store.claims).toHaveLength(0)
    })

    it("ignores a fulfilled signal aimed at an incoming row", async () => {
      const store = new FakeStore()
      store.rows["req-1"] = outgoingRow({ direction: "incoming" })
      const receiver = new RequestReceiver(
        store,
        noopLogger,
        undefined,
        txReads({ tx: matchingTx }),
      )
      const result = await receiver.process({ content: fulfilledContent })
      expect(result).toEqual({ status: "ignored", reason: "not-outgoing" })
    })

    it("records a claim when the verified-transfer lookup throws (degrade, not defer)", async () => {
      const store = new FakeStore()
      store.rows["req-1"] = outgoingRow()
      const receiver = new RequestReceiver(store, noopLogger, undefined, txReads({ throws: true }))
      const result = await receiver.process({ content: fulfilledContent })
      expect(result).toEqual({ status: "accepted", kind: "request-fulfilled" })
      expect(store.claims).toHaveLength(1)
    })

    it("still binding-gates a contact row before verification", async () => {
      const store = new FakeStore()
      store.rows["req-1"] = outgoingRow()
      const receiver = new RequestReceiver(
        store,
        noopLogger,
        bindingOf({ alice: "0xalice" }),
        txReads({ tx: matchingTx }),
      )
      const result = await receiver.process({
        content: fulfilledContent,
        senderXmtpAddress: "0xmallory",
      })
      expect(result).toEqual({ status: "ignored", reason: "sender-binding-mismatch" })
      expect(store.applies).toHaveLength(0)
      expect(store.claims).toHaveLength(0)
    })

    it("lets an unbindable link row (empty contactTag) through to verification", async () => {
      const store = new FakeStore()
      store.rows["req-1"] = outgoingRow({ contactTag: "" })
      const receiver = new RequestReceiver(
        store,
        noopLogger,
        bindingOf({}),
        txReads({ tx: matchingTx }),
      )
      const result = await receiver.process({
        content: fulfilledContent,
        senderXmtpAddress: "0xanyone",
      })
      expect(result).toEqual({ status: "accepted", kind: "request-fulfilled" })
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
      senderXmtpAddress: "0xMallory",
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
