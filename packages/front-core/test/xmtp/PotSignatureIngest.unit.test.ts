import { describe, expect, it } from "vitest"
import {
  computePotProposalHash,
  potProposalFromWire,
  type AztecPotSignatureContent,
  type PotProposalWire,
} from "@obsidion/sdk"
import { PotSignatureIngest, type PotRoster } from "../../src/xmtp/PotSignatureIngest"
import { PotSignatureStore, type PotSignatureRow } from "../../src/core/storages/PotSignatureStore"
import { InMemoryStorageAdapter } from "../__test-helpers__/InMemoryStorageAdapter"

const POT = "0x" + "11".repeat(32)
const PEER = "0xPeerBob"
const roster: PotRoster = {
  memberAddresses: ["0xalice", "0xbob"],
  signerPubkeys: ["0x" + "a1".repeat(64), "0x" + "b1".repeat(64)],
}
const proposal: PotProposalWire = {
  action: "close" as const,
  salt: "0x" + "13".repeat(32),
  validUntil: 1_790_000_000,
  legs: [],
  shares: ["100", "400"],
  debits: ["0", "0"],
}
const content: AztecPotSignatureContent = {
  kind: "pot-signature",
  requestId: "pot-sig-1",
  potAddress: POT,
  networkId: "aztec-sandbox",
  proposalHash: computePotProposalHash(potProposalFromWire(proposal)),
  proposal,
  memberIndex: 1,
  senderTag: "bob",
  signature: "0x" + "ab".repeat(64),
}

function harness(
  overrides: {
    roster?: PotRoster | null
    valid?: boolean
    proposalHash?: string
    identity?: { xmtpAddress?: string; l2Address?: string } | null
    bindingThrows?: boolean
    verifierThrows?: boolean
    inserted?: boolean
  } = {},
) {
  const rows: { pot: string; row: PotSignatureRow }[] = []
  const verified: unknown[] = []
  const lookups: string[] = []
  const ingest = new PotSignatureIngest(
    {
      addIfAbsent: async (pot, row) => {
        rows.push({ pot, row })
        return { inserted: overrides.inserted ?? true }
      },
    },
    { resolvePotRoster: async () => (overrides.roster === undefined ? roster : overrides.roster) },
    {
      verify: async (input) => {
        if (overrides.verifierThrows) throw new Error("asset layer not ready")
        verified.push(input)
        return {
          valid: overrides.valid ?? true,
          proposalHash: overrides.proposalHash ?? content.proposalHash,
        }
      },
    },
    {
      resolveTagIdentity: async (tag) => {
        lookups.push(tag)
        if (overrides.bindingThrows) throw new Error("registry down")
        return overrides.identity === undefined
          ? { xmtpAddress: PEER, l2Address: "0xBOB" }
          : overrides.identity
      },
    },
  )
  return { ingest, rows, verified, lookups }
}

describe("PotSignatureIngest", () => {
  it("stores a signature that passes roster, binding, hash, and Schnorr checks", async () => {
    const h = harness()
    expect(await h.ingest.ingest(content, [PEER])).toEqual({
      status: "accepted",
      kind: "pot-signature",
    })
    expect(h.rows[0].pot).toBe(POT)
    expect(h.rows[0].row).toMatchObject({
      proposalHash: content.proposalHash,
      proposal,
      memberIndex: 1,
      pubkey: roster.signerPubkeys[1],
      signature: content.signature,
      senderTag: "bob",
      senderXmtpAddress: PEER,
    })
    expect(h.verified[0]).toMatchObject({ pubkey: roster.signerPubkeys[1], potAddress: POT })
  })

  it("reports duplicate when the store already holds the slot", async () => {
    const h = harness({ inserted: false })
    expect(await h.ingest.ingest(content, [PEER])).toEqual({ status: "duplicate" })
  })

  it("ignores pots this device holds no link for", async () => {
    const h = harness({ roster: null })
    expect(await h.ingest.ingest(content, [PEER])).toEqual({
      status: "ignored",
      reason: "unknown-pot",
    })
    expect(h.rows).toHaveLength(0)
  })

  it("ignores a slot outside the roster, a proposal of the wrong width, a malformed one, or a hash that does not match it", async () => {
    const h = harness()
    const ignored = { status: "ignored", reason: "invalid-pot-signature" }
    expect(await h.ingest.ingest({ ...content, memberIndex: 5 }, [PEER])).toEqual(ignored)
    const wide = { ...proposal, shares: ["1", "2", "3"], debits: ["0", "0", "0"] }
    expect(
      await h.ingest.ingest(
        {
          ...content,
          proposal: wide,
          proposalHash: computePotProposalHash(potProposalFromWire(wide)),
        },
        [PEER],
      ),
    ).toEqual(ignored)
    const refundWithLeg = {
      ...proposal,
      action: "refund" as const,
      legs: [{ to: "0x" + "44".repeat(32), amountAtomic: "1" }],
    }
    expect(await h.ingest.ingest({ ...content, proposal: refundWithLeg }, [PEER])).toEqual(ignored)
    expect(
      await h.ingest.ingest({ ...content, proposal: { ...proposal, shares: ["100", "401"] } }, [
        PEER,
      ]),
    ).toEqual(ignored)
    expect(h.rows).toHaveLength(0)
    expect(h.verified).toHaveLength(0)
  })

  it("keeps the bundle id a signature arrived with", async () => {
    const h = harness()
    await h.ingest.ingest({ ...content, bundleId: "bundle-1" }, [PEER])
    expect(h.rows[0].row.bundleId).toBe("bundle-1")
  })

  it("drops a sender whose tag is not bound to the DM peer or not the member at the slot", async () => {
    expect(await harness().ingest.ingest(content, ["0xSomeoneElse"])).toEqual({
      status: "ignored",
      reason: "sender-binding-mismatch",
    })
    expect(
      await harness({ identity: { xmtpAddress: PEER, l2Address: "0xalice" } }).ingest.ingest(
        content,
        [PEER],
      ),
    ).toEqual({ status: "ignored", reason: "sender-binding-mismatch" })
  })

  it("parks a sender whose tag does not resolve yet, rather than calling it a mismatch", async () => {
    expect(await harness({ identity: null }).ingest.ingest(content, [PEER])).toEqual({
      status: "ignored",
      reason: "sender-unresolved",
    })
  })

  it("drops an invalid signature or a verdict over another hash", async () => {
    expect(await harness({ valid: false }).ingest.ingest(content, [PEER])).toEqual({
      status: "ignored",
      reason: "invalid-pot-signature",
    })
    expect(
      await harness({ proposalHash: "0x" + "99".repeat(32) }).ingest.ingest(content, [PEER]),
    ).toEqual({ status: "ignored", reason: "invalid-pot-signature" })
  })

  it("defers when the registry or the verifier is unavailable", async () => {
    expect(await harness({ bindingThrows: true }).ingest.ingest(content, [PEER])).toEqual({
      status: "deferred",
      reason: "binding-resolver-unavailable",
    })
    expect(await harness({ verifierThrows: true }).ingest.ingest(content, [PEER])).toEqual({
      status: "deferred",
      reason: "pot-verifier-unavailable",
    })
  })
})

describe("PotSignatureIngest — this wallet's own signature from its other device", () => {
  // Bob's second device reads the copy of the signature bob's first device sent to alice.
  const own = { tag: "bob", l2Address: "0xBOB" }
  const ALICE_PEER = "0xpeeralice"

  it("stores it as mine, bound by its own address, with no registry read", async () => {
    const h = harness()
    expect(await h.ingest.ingest(content, [ALICE_PEER], own)).toEqual({
      status: "accepted",
      kind: "pot-signature",
    })
    expect(h.lookups).toEqual([])
    expect(h.rows[0].row).toMatchObject({
      memberIndex: 1,
      signature: content.signature,
      mine: true,
    })
    expect(h.rows[0].row.senderTag).toBeUndefined()
  })

  it("still checks the signature against the slot's roster key", async () => {
    const h = harness({ valid: false })
    expect(await h.ingest.ingest(content, [ALICE_PEER], own)).toEqual({
      status: "ignored",
      reason: "invalid-pot-signature",
    })
    expect(h.verified[0]).toMatchObject({ pubkey: roster.signerPubkeys[1] })
  })

  it("refuses a slot that is not this wallet's address", async () => {
    const h = harness()
    expect(await h.ingest.ingest({ ...content, memberIndex: 0 }, [ALICE_PEER], own)).toMatchObject({
      status: "ignored",
    })
    expect(
      await h.ingest.ingest(content, [ALICE_PEER], { tag: "bob", l2Address: "0xalice" }),
    ).toEqual({ status: "ignored", reason: "sender-binding-mismatch" })
    expect(h.rows).toEqual([])
  })

  it("takes the peer path when the claimed tag is not this wallet's", async () => {
    const h = harness()
    expect(
      await h.ingest.ingest(content, [ALICE_PEER], { tag: "alice", l2Address: "0xalice" }),
    ).toEqual({ status: "ignored", reason: "sender-binding-mismatch" })
    expect(h.lookups).toEqual(["bob"])
  })

  it("is a duplicate on the device that signed it", async () => {
    const store = new PotSignatureStore(new InMemoryStorageAdapter())
    await store.addIfAbsent(POT, {
      proposalHash: content.proposalHash,
      proposal,
      memberIndex: 1,
      pubkey: roster.signerPubkeys[1]!,
      signature: content.signature,
      mine: true,
      receivedAt: 1,
    })
    const ingest = new PotSignatureIngest(
      store,
      { resolvePotRoster: async () => roster },
      { verify: async () => ({ valid: true, proposalHash: content.proposalHash }) },
      { resolveTagIdentity: async () => null },
    )
    expect(await ingest.ingest(content, [ALICE_PEER], own)).toEqual({ status: "duplicate" })
    expect(await store.list(POT)).toHaveLength(1)
  })
})
