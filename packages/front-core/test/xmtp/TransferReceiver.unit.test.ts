import { describe, expect, it } from "vitest"
import { ConfirmationTracker } from "../../src/core/services/transactions/ConfirmationTracker"

import { TransferReceiver } from "../../src/xmtp/TransferReceiver"
import { NoAccountError } from "../../src/core/storages/TransactionStorage"
import type {
  ContactsByL2,
  ITagForwardResolver,
  ITokenTransferVerifier,
  NewIncomingTokenTx,
  ReceiveInput,
  TransactionStoreWrites,
  TransferEventClaimsEnvelope,
  VerifiedTransferEvent,
} from "../../src/xmtp/receiverTypes"
import type {
  NodeLike,
  TxReceiptLike,
} from "../../src/core/services/transactions/nodeLike"
import type { TokenTransaction } from "../../src/types/transactions"

// ---------------------------------------------------------------------------
// Test fixtures
// ---------------------------------------------------------------------------

const SELF_L2 = "0x00000000000000000000000000000000000000000000000000000000feedface"
const SENDER_L2 = "0x000000000000000000000000000000000000000000000000000000000a11ce555"
const TOKEN_ADDR = "0x00000000000000000000000000000000000000000000000000000000deadbeef"
const TX_HASH = "0x" + "ab".repeat(32)

function sampleContent(overrides: Record<string, unknown> = {}) {
  return {
    senderTag: "alice",
    token: TOKEN_ADDR,
    tokenSymbol: "BOLD",
    amount: "1000000",
    decimals: 6,
    memo: "thanks",
    networkId: "aztec-sandbox",
    txHash: TX_HASH,
    ...overrides,
  } as unknown as ReceiveInput["content"]
}

function sampleInput(overrides: Partial<ReceiveInput> = {}): ReceiveInput {
  return {
    content: sampleContent(),
    peerAddress: "0xAbCDef0000000000000000000000000000001234",
    xmtpMessageId: "xmtp-msg-1",
    receivedAtMs: 1_715_000_000_000,
    currentAccount: { tag: "bob", l2Address: SELF_L2, rollupId: "1" },
    ...overrides,
  }
}

// ---------------------------------------------------------------------------
// Hand-rolled fakes
// ---------------------------------------------------------------------------

class FakeVerifier implements ITokenTransferVerifier {
  calls: Array<{ claims: TransferEventClaimsEnvelope }> = []
  /** Override per test. Default = success with event built from claims. */
  impl?: (
    claims: TransferEventClaimsEnvelope,
  ) => Promise<
    | { ok: true; event: VerifiedTransferEvent }
    | { ok: false; reason: "rejected" | "threw"; cause?: unknown }
  >

  async verify(claims: TransferEventClaimsEnvelope) {
    this.calls.push({ claims })
    if (this.impl) return this.impl(claims)
    return {
      ok: true as const,
      event: {
        from: claims.sender,
        to: claims.recipient,
        amount: claims.amount,
        txHash: claims.txHash,
        blockNumber: claims.blockNumber,
      },
    }
  }
}

class FakeTagResolver implements ITagForwardResolver {
  calls: Array<{ tag: string; rollupId: string }> = []
  impl?: (tag: string, rollupId: string) => Promise<{ l2Address: string } | null>

  async resolveL2(tag: string, rollupId: string) {
    this.calls.push({ tag, rollupId })
    if (this.impl) return this.impl(tag, rollupId)
    // Default: tag "alice" resolves to SENDER_L2; anything else null.
    if (tag === "alice") return { l2Address: SENDER_L2 }
    return null
  }
}

class FakeContacts implements ContactsByL2 {
  calls: string[] = []
  registerCalls: Array<{ tag: string; l2Address: string }> = []
  impl?: (addr: string) => Promise<{ tag: string } | null>
  registerImpl?: (args: { tag: string; l2Address: string }) => Promise<void>

  async findByL2Address(addr: string) {
    this.calls.push(addr)
    if (this.impl) return this.impl(addr)
    return null
  }

  registerL2?: ContactsByL2["registerL2"] = async (args) => {
    this.registerCalls.push(args)
    if (this.registerImpl) await this.registerImpl(args)
  }
}

class FakeStore implements TransactionStoreWrites {
  findCalls: string[] = []
  addCalls: NewIncomingTokenTx[] = []
  existingByHash = new Map<string, TokenTransaction>()
  /** Override the add path (e.g. to simulate NoAccountError or race). */
  addImpl?: (
    input: NewIncomingTokenTx,
  ) => Promise<{ tx: TokenTransaction; inserted: boolean }>

  async findByTxHash(txHash: string) {
    this.findCalls.push(txHash)
    return this.existingByHash.get(txHash) ?? null
  }

  async addIncomingTokenTransaction(input: NewIncomingTokenTx) {
    this.addCalls.push(input)
    if (this.addImpl) return this.addImpl(input)
    // Default: in-lock idempotency mirrors the real store. If a row exists
    // for this txHash, return it with inserted:false.
    const prior = this.existingByHash.get(input.txHash)
    if (prior) {
      return { tx: prior, inserted: false }
    }
    const tx: TokenTransaction = {
      action: "receive",
      token: input.token,
      timestamp: input.timestamp,
      status: "success",
      txHash: input.txHash,
      from: input.from,
      to: input.to,
      senderL2Address: input.senderL2Address,
      memo: input.memo,
      xmtpMessageId: input.xmtpMessageId,
    }
    this.existingByHash.set(input.txHash, tx)
    return { tx, inserted: true }
  }
}

/**
 * Default fake `NodeLike` — returns a mined receipt at `blockNumber: 12345`
 * (matching the sample payload). Override `impl` per test to drive the
 * `block-not-yet-available` defer path and throw-handling.
 */
class FakeNode implements NodeLike {
  calls: string[] = []
  impl?: (txHash: string) => Promise<TxReceiptLike>

  async getTxReceipt(txHash: string): Promise<TxReceiptLike> {
    this.calls.push(txHash)
    if (this.impl) return this.impl(txHash)
    return { status: "checkpointed", blockNumber: 12345 }
  }
}

function buildReceiver(opts: {
  verifier?: FakeVerifier
  tags?: FakeTagResolver
  contacts?: FakeContacts
  store?: FakeStore
  node?: FakeNode
} = {}) {
  const verifier = opts.verifier ?? new FakeVerifier()
  const tags = opts.tags ?? new FakeTagResolver()
  const contacts = opts.contacts ?? new FakeContacts()
  const store = opts.store ?? new FakeStore()
  const node = opts.node ?? new FakeNode()
  const receiver = new TransferReceiver(verifier, tags, contacts, store, node)
  return { receiver, verifier, tags, contacts, store, node }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("TransferReceiver", () => {
  describe("happy paths", () => {
    it("accepts a verified transfer with a known contact attribution", async () => {
      const contacts = new FakeContacts()
      contacts.impl = async (addr) => (addr === SENDER_L2 ? { tag: "alice-display" } : null)

      const { receiver, store } = buildReceiver({ contacts })

      const result = await receiver.processMessage(sampleInput())

      expect(result.status).toBe("accepted")
      if (result.status !== "accepted") throw new Error("unreachable")
      expect(result.txHash).toBe(TX_HASH)
      expect(result.transaction.action).toBe("receive")
      expect(result.transaction.from).toBe("alice-display")
      expect(result.transaction.senderL2Address).toBe(SENDER_L2)
      expect(result.transaction.memo).toBe("thanks")
      expect(result.transaction.xmtpMessageId).toBe("xmtp-msg-1")
      expect(result.transaction.token.amount).toBe(1) // 1_000_000 / 10^6
      expect(store.addCalls).toHaveLength(1)
    })

    it("registers an accepted transfer with the confirmation tracker", async () => {
      ConfirmationTracker.reset()
      const tracker = ConfirmationTracker.get({ node: { getTxReceipt: async () => ({ status: "proposed" }) } })
      const tracked: string[] = []
      const originalTrack = tracker.track.bind(tracker)
      tracker.track = (txHash: string, anchor?: { blockNumber?: number; blockHash?: string }) => {
        tracked.push(txHash)
        return originalTrack(txHash, anchor)
      }
      try {
        const { receiver } = buildReceiver({})
        const result = await receiver.processMessage(sampleInput())
        expect(result.status).toBe("accepted")
        expect(tracked).toEqual([TX_HASH])
      } finally {
        ConfirmationTracker.reset()
      }
    })

    it("does not track a duplicate transfer", async () => {
      ConfirmationTracker.reset()
      const tracker = ConfirmationTracker.get({ node: { getTxReceipt: async () => ({ status: "proposed" }) } })
      const tracked: string[] = []
      tracker.track = (txHash: string) => {
        tracked.push(txHash)
      }
      try {
        const { receiver, store } = buildReceiver({})
        await receiver.processMessage(sampleInput())
        tracked.length = 0
        const dup = await receiver.processMessage(sampleInput())
        expect(dup.status).toBe("duplicate")
        expect(tracked).toEqual([])
        expect(store.addCalls).toHaveLength(1)
      } finally {
        ConfirmationTracker.reset()
      }
    })

    it("falls back to the raw L2 address when no contact is known and auto-add is disabled", async () => {
      const contacts = new FakeContacts()
      delete contacts.registerL2
      const { receiver } = buildReceiver({ contacts })
      const result = await receiver.processMessage(sampleInput())

      expect(result.status).toBe("accepted")
      if (result.status !== "accepted") throw new Error("unreachable")
      expect(result.transaction.from).toBe(SENDER_L2)
    })

    it("auto-adds a verified transfer sender when no contact is known", async () => {
      const contacts = new FakeContacts()
      contacts.impl = async () => null

      const { receiver } = buildReceiver({ contacts })
      const result = await receiver.processMessage(sampleInput())

      expect(result.status).toBe("accepted")
      if (result.status !== "accepted") throw new Error("unreachable")
      expect(contacts.registerCalls).toEqual([{ tag: "alice", l2Address: SENDER_L2 }])
      expect(result.transaction.from).toBe("alice")
    })

    it("falls back to the raw L2 address when auto-add fails", async () => {
      const contacts = new FakeContacts()
      contacts.impl = async () => null
      contacts.registerImpl = async () => {
        throw new Error("duplicate")
      }

      const { receiver } = buildReceiver({ contacts })
      const result = await receiver.processMessage(sampleInput())

      expect(result.status).toBe("accepted")
      if (result.status !== "accepted") throw new Error("unreachable")
      expect(contacts.registerCalls).toEqual([{ tag: "alice", l2Address: SENDER_L2 }])
      expect(result.transaction.from).toBe(SENDER_L2)
    })

    it("short-circuits to duplicate when txHash is already in the store", async () => {
      const store = new FakeStore()
      const existing: TokenTransaction = {
        action: "receive",
        token: {
          address: TOKEN_ADDR,
          name: "BOLD",
          symbol: "BOLD",
          decimals: 6,
          logo: "",
          amount: 1,
          price: 0,
        },
        timestamp: 0,
        status: "success",
        txHash: TX_HASH,
        from: "alice",
        to: "bob",
      }
      store.existingByHash.set(TX_HASH, existing)

      const { receiver, verifier } = buildReceiver({ store })
      const result = await receiver.processMessage(sampleInput())

      expect(result.status).toBe("duplicate")
      // Verifier WAS called — ordering invariant: dedup runs AFTER verification.
      expect(verifier.calls).toHaveLength(1)
      // No second insert.
      expect(store.addCalls).toHaveLength(0)
    })

    it("ignores payload.senderTag for display attribution", async () => {
      // Payload claims senderTag "alice"; tag registry resolves alice → SENDER_L2;
      // contact lookup on SENDER_L2 returns "bob-display". The displayed `from`
      // is the contact tag, not the payload's senderTag.
      const contacts = new FakeContacts()
      contacts.impl = async () => ({ tag: "bob-display" })

      const { receiver } = buildReceiver({ contacts })
      const result = await receiver.processMessage(sampleInput())

      expect(result.status).toBe("accepted")
      if (result.status !== "accepted") throw new Error("unreachable")
      expect(result.transaction.from).toBe("bob-display")
    })
  })

  describe("schema gates", () => {
    it("rejects when txHash is absent (defensive; codec already enforces it)", async () => {
      const { receiver, verifier } = buildReceiver()
      const input = sampleInput({ content: sampleContent({ txHash: undefined }) })

      const result = await receiver.processMessage(input)

      expect(result.status).toBe("rejected")
      if (result.status !== "rejected") throw new Error("unreachable")
      expect(result.reason).toBe("no-tx-hash")
      expect(verifier.calls).toHaveLength(0)
    })

    it("rejects when memo exceeds 500 chars (defense-in-depth)", async () => {
      const { receiver } = buildReceiver()
      const longMemo = "a".repeat(501)
      const input = sampleInput({ content: sampleContent({ memo: longMemo }) })

      const result = await receiver.processMessage(input)

      expect(result.status).toBe("rejected")
      if (result.status !== "rejected") throw new Error("unreachable")
      expect(result.reason).toBe("schema-invalid")
    })

    it("rejects when senderTag is missing", async () => {
      const { receiver, tags, verifier } = buildReceiver()
      const input = sampleInput({ content: sampleContent({ senderTag: "" }) })

      const result = await receiver.processMessage(input)

      expect(result.status).toBe("rejected")
      if (result.status !== "rejected") throw new Error("unreachable")
      expect(result.reason).toBe("no-sender-tag")
      expect(tags.calls).toHaveLength(0)
      expect(verifier.calls).toHaveLength(0)
    })

    // Note: the pre-filter against `offchainEvent.recipient` was removed
    // in codec 2.0; there is no claim-vs-content recipient to compare.
    // Recipient equality is enforced authoritatively in step 8 by checking
    // the verifier's decoded `event.to` (covered below).
  })

  describe("tag resolution", () => {
    it("defers when the tag resolver throws (network outage)", async () => {
      const tags = new FakeTagResolver()
      tags.impl = async () => {
        throw new Error("ENS gateway 503")
      }
      const { receiver, verifier } = buildReceiver({ tags })

      const result = await receiver.processMessage(sampleInput())

      expect(result.status).toBe("deferred")
      if (result.status !== "deferred") throw new Error("unreachable")
      expect(result.reason).toBe("tag-resolver-unavailable")
      expect(verifier.calls).toHaveLength(0)
    })

    it("rejects when the tag is unregistered", async () => {
      const tags = new FakeTagResolver()
      tags.impl = async () => null
      const { receiver, verifier } = buildReceiver({ tags })

      const result = await receiver.processMessage(sampleInput())

      expect(result.status).toBe("rejected")
      if (result.status !== "rejected") throw new Error("unreachable")
      expect(result.reason).toBe("sender-tag-unknown")
      expect(verifier.calls).toHaveLength(0)
    })

    it("uses the resolver's L2 address as the sole authority — a conflicting display contact never overrides it", async () => {
      // Post-cutover the resolver reads the Registry; there is no tag→address
      // cache the receiver could short-circuit on. A display contact keyed to a
      // DIFFERENT address must not change which L2 address the sender resolves
      // to — the resolver (Registry) wins and the verifier binds it to the
      // on-chain event.
      const tags = new FakeTagResolver()
      tags.impl = async () => ({ l2Address: SENDER_L2 })
      const contacts = new FakeContacts()
      contacts.impl = async (addr) =>
        addr === SENDER_L2 ? { tag: "alice-display" } : { tag: "stale-someone-else" }
      const { receiver } = buildReceiver({ tags, contacts })

      const result = await receiver.processMessage(sampleInput())

      expect(result.status).toBe("accepted")
      if (result.status !== "accepted") throw new Error("unreachable")
      expect(result.transaction.senderL2Address).toBe(SENDER_L2)
    })
  })

  describe("verifier outcomes", () => {
    it("defers on verifier-rejected (transient — wiring owns the soft-retry budget)", async () => {
      const verifier = new FakeVerifier()
      verifier.impl = async () => ({ ok: false as const, reason: "rejected" as const })
      const { receiver, store } = buildReceiver({ verifier })

      const result = await receiver.processMessage(sampleInput())

      expect(result.status).toBe("deferred")
      if (result.status !== "deferred") throw new Error("unreachable")
      expect(result.reason).toBe("verifier-rejected-transient")
      expect(store.addCalls).toHaveLength(0)
    })

    it("defers on verifier throw", async () => {
      const verifier = new FakeVerifier()
      verifier.impl = async () => ({
        ok: false as const,
        reason: "threw" as const,
        cause: new Error("PXE down"),
      })
      const { receiver, store } = buildReceiver({ verifier })

      const result = await receiver.processMessage(sampleInput())

      expect(result.status).toBe("deferred")
      if (result.status !== "deferred") throw new Error("unreachable")
      expect(result.reason).toBe("verifier-threw")
      expect(store.addCalls).toHaveLength(0)
    })

    it("rejects (recipient-not-self, post-verifier) when event.to mismatches account", async () => {
      // Simulate adapter misconfiguration — the verifier confirms a valid
      // transfer but the synthesized event.to does not equal the current
      // account's L2 address. The receiver's defense-in-depth catches it.
      const verifier = new FakeVerifier()
      verifier.impl = async (claims) => ({
        ok: true as const,
        event: {
          from: claims.sender,
          to: "0x0000000000000000000000000000000000000000000000000000000000000abc",
          amount: claims.amount,
          txHash: claims.txHash,
          blockNumber: claims.blockNumber,
        },
      })
      const { receiver, store } = buildReceiver({ verifier })

      const result = await receiver.processMessage(sampleInput())

      expect(result.status).toBe("rejected")
      if (result.status !== "rejected") throw new Error("unreachable")
      expect(result.reason).toBe("recipient-not-self")
      expect(store.addCalls).toHaveLength(0)
    })

    it("rejects (claims-mismatch) when event.from differs from claimed sender", async () => {
      const verifier = new FakeVerifier()
      verifier.impl = async (claims) => ({
        ok: true as const,
        event: {
          from: "0x0000000000000000000000000000000000000000000000000000000000000def",
          to: claims.recipient,
          amount: claims.amount,
          txHash: claims.txHash,
          blockNumber: claims.blockNumber,
        },
      })
      const { receiver, store } = buildReceiver({ verifier })

      const result = await receiver.processMessage(sampleInput())

      expect(result.status).toBe("rejected")
      if (result.status !== "rejected") throw new Error("unreachable")
      expect(result.reason).toBe("claims-mismatch")
      expect(store.addCalls).toHaveLength(0)
    })
  })

  describe("cross-writer race", () => {
    it("reports duplicate when pre-lock check misses but in-lock check returns inserted:false", async () => {
      // Simulates the race: TransferReceiver's pre-lock findByTxHash returns
      // null (no row yet), but by the time addIncomingTokenTransaction acquires
      // the lock, another writer has already inserted the same txHash. The
      // store returns the existing row with inserted:false; the receiver must
      // report `duplicate`, not `accepted`.
      const store = new FakeStore()
      store.addImpl = async (input) => ({
        tx: {
          action: "receive",
          token: input.token,
          timestamp: input.timestamp,
          status: "success",
          txHash: input.txHash,
          from: "first-writer",
          to: input.to,
          senderL2Address: input.senderL2Address,
        },
        inserted: false,
      })

      const { receiver } = buildReceiver({ store })
      const result = await receiver.processMessage(sampleInput())

      expect(result.status).toBe("duplicate")
      if (result.status !== "duplicate") throw new Error("unreachable")
      expect(result.txHash).toBe(TX_HASH)
    })
  })

  describe("store errors", () => {
    it("defers on NoAccountError from the store", async () => {
      const store = new FakeStore()
      store.addImpl = async () => {
        throw new NoAccountError()
      }
      const { receiver } = buildReceiver({ store })

      const result = await receiver.processMessage(sampleInput())

      expect(result.status).toBe("deferred")
      if (result.status !== "deferred") throw new Error("unreachable")
      expect(result.reason).toBe("no-account")
    })

    it("defers on a generic store throw with store-write-failure", async () => {
      const store = new FakeStore()
      store.addImpl = async () => {
        throw new Error("disk full")
      }
      const { receiver } = buildReceiver({ store })

      const result = await receiver.processMessage(sampleInput())

      expect(result.status).toBe("deferred")
      if (result.status !== "deferred") throw new Error("unreachable")
      expect(result.reason).toBe("store-write-failure")
    })
  })

  describe("verifier inputs", () => {
    it("passes useRawAmount: true and the raw bigint string in claims.amount", async () => {
      const verifier = new FakeVerifier()
      const { receiver } = buildReceiver({ verifier })

      await receiver.processMessage(sampleInput())

      expect(verifier.calls).toHaveLength(1)
      const claims = verifier.calls[0].claims
      expect(claims.useRawAmount).toBe(true)
      expect(claims.amount).toBe("1000000")
      expect(claims.txHash).toBe(TX_HASH)
      expect(claims.sender).toBe(SENDER_L2)
      expect(claims.recipient).toBe(SELF_L2)
    })

    it("always supplies claims.txHash (closes the verifier's optional-txHash branch)", async () => {
      const verifier = new FakeVerifier()
      const { receiver } = buildReceiver({ verifier })

      await receiver.processMessage(sampleInput())

      expect(verifier.calls[0].claims.txHash).toBe(TX_HASH)
    })
  })

  describe("never throws contract", () => {
    it("returns a discriminated status even when the contact lookup throws", async () => {
      const contacts = new FakeContacts()
      contacts.impl = async () => {
        throw new Error("contact store offline")
      }
      const { receiver, store } = buildReceiver({ contacts })

      const result = await receiver.processMessage(sampleInput())

      // Contact lookup failure is non-fatal; we fall back to raw L2 address.
      expect(result.status).toBe("accepted")
      if (result.status !== "accepted") throw new Error("unreachable")
      expect(result.transaction.from).toBe(SENDER_L2)
      expect(store.addCalls).toHaveLength(1)
    })
  })

  // ---------------------------------------------------------------------------
  // Unit 5: block-not-yet-available defer + receipt-derived blockNumber override
  // ---------------------------------------------------------------------------
  describe("receipt probe (Unit 5)", () => {
    it("defers with block-not-yet-available + pendingHint when receipt has no blockNumber", async () => {
      const node = new FakeNode()
      node.impl = async () => ({ status: "pending" }) // blockNumber undefined
      const { receiver, verifier, store } = buildReceiver({ node })

      const result = await receiver.processMessage(sampleInput())

      expect(result.status).toBe("deferred")
      if (result.status !== "deferred") throw new Error("unreachable")
      expect(result.reason).toBe("block-not-yet-available")
      expect(result.pendingHint).toBeDefined()
      expect(result.pendingHint?.txHash).toBe(TX_HASH)
      expect(result.pendingHint?.senderTag).toBe("alice")
      expect(result.pendingHint?.tokenAddress).toBe(TOKEN_ADDR)
      expect(result.pendingHint?.tokenSymbol).toBe("BOLD")
      expect(result.pendingHint?.tokenDecimals).toBe(6)
      expect(result.pendingHint?.memo).toBe("thanks")
      expect(result.pendingHint?.xmtpMessageId).toBe("xmtp-msg-1")
      expect(result.pendingHint?.claims.sender).toBe(SENDER_L2)
      expect(result.pendingHint?.claims.recipient).toBe(SELF_L2)
      // Receipt probe ran; verifier did NOT run (no block yet).
      expect(node.calls).toEqual([TX_HASH])
      expect(verifier.calls).toHaveLength(0)
      expect(store.addCalls).toHaveLength(0)
    })

    it("receipt has blockNumber → verifier called with receipt-derived blockNumber", async () => {
      // Sender payload claims blockNumber=12345; receipt returns 12345 (the
      // receipt-derived value is still what the verifier receives).
      const node = new FakeNode()
      node.impl = async () => ({ status: "checkpointed", blockNumber: 12345 })
      const { receiver, verifier, store } = buildReceiver({ node })

      const result = await receiver.processMessage(sampleInput())

      expect(result.status).toBe("accepted")
      expect(verifier.calls).toHaveLength(1)
      expect(verifier.calls[0].claims.blockNumber).toBe(12345)
      expect(store.addCalls).toHaveLength(1)
    })

    it("the receipt block is the only source — verifier sees the receipt's blockNumber", async () => {
      const node = new FakeNode()
      node.impl = async () => ({ status: "checkpointed", blockNumber: 43 })
      const { receiver, verifier } = buildReceiver({ node })

      const result = await receiver.processMessage(sampleInput())

      expect(result.status).toBe("accepted")
      expect(verifier.calls).toHaveLength(1)
      expect(verifier.calls[0].claims.blockNumber).toBe(43)
    })

    it("defers with node-unavailable when getTxReceipt throws", async () => {
      const node = new FakeNode()
      node.impl = async () => {
        throw new Error("node 503")
      }
      const { receiver, verifier, store } = buildReceiver({ node })

      const result = await receiver.processMessage(sampleInput())

      expect(result.status).toBe("deferred")
      if (result.status !== "deferred") throw new Error("unreachable")
      expect(result.reason).toBe("node-unavailable")
      // No verifier call, no hint payload (driver leaves cursor unmoved).
      expect(result.pendingHint).toBeUndefined()
      expect(verifier.calls).toHaveLength(0)
      expect(store.addCalls).toHaveLength(0)
    })
  })
})
