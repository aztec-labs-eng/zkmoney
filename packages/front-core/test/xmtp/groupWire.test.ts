import { describe, expect, it } from "vitest"
import type { AztecPaymentRequestContent, AztecPotSignatureContent } from "@obsidion/sdk"
import {
  PotSignatureIngest,
  RequestReceiver,
  buildChatMessages,
  incomingRequestToRow,
  potBubbleLabel,
  potKindOf,
  type IncomingRequestInput,
  type LinkJoinInput,
  type PotRoster,
  type PotSignatureRow,
  type RequestStoreWrites,
  type StoredRequestView,
} from "../../src/index.js"

const TOKEN = "0x" + "aa".repeat(32)
const POT = "0x" + "11".repeat(32)
const PEER = "0xpeerbob"
const SALT = "0x0a" + "5a".repeat(31)

/** `potKind` / `salt` are optional wire fields; tests set them structurally. */
const wire = <T>(content: T, extras: Record<string, unknown>): T => ({ ...content, ...extras } as T)

const invite: AztecPaymentRequestContent = {
  kind: "request",
  requestId: "invite-1",
  requesterTag: "maria",
  amountAtomic: "0",
  token: TOKEN,
  decimals: 18,
  networkId: "aztec-sandbox",
  invite: "split-pot",
  potMode: "multisig",
}

function receiverHarness() {
  const added: IncomingRequestInput[] = []
  const joins: LinkJoinInput[] = []
  const rows: Record<string, StoredRequestView> = {}
  const store: RequestStoreWrites = {
    addIncomingRequest: async (input) => {
      added.push(input)
      return { inserted: true }
    },
    applyStatus: async () => ({ applied: true }),
    findById: async (id) => rows[id] ?? null,
    addLinkJoin: async (input) => {
      joins.push(input)
      return { inserted: true }
    },
  }
  const binding = { resolveXmtpBinding: async (tag: string) => (tag === "mallory" ? null : PEER) }
  return { added, joins, rows, receiver: new RequestReceiver(store, undefined, binding) }
}

describe("group invites on the request wire", () => {
  it("persists a group invite's kind on the incoming row", async () => {
    const h = receiverHarness()
    const status = await h.receiver.process({
      content: wire(invite, { potKind: "group" }),
      senderXmtpAddress: PEER,
    })
    expect(status).toEqual({ status: "accepted", kind: "request" })
    expect(h.added[0].potKind).toBe("group")
    expect(incomingRequestToRow(h.added[0]).potKind).toBe("group")
  })

  it("reads an invite with no potKind as a pot", async () => {
    const h = receiverHarness()
    await h.receiver.process({ content: invite, senderXmtpAddress: PEER })
    expect(h.added[0].potKind).toBe("pot")
    expect(potKindOf(incomingRequestToRow(h.added[0]))).toBe("pot")
  })

  it("carries the kind onto an invite-link join row", async () => {
    const h = receiverHarness()
    const accepted: AztecPaymentRequestContent = {
      kind: "request-accepted",
      requestId: "group-invite-d1-carol",
      networkId: "aztec-sandbox",
      joinerTag: "carol",
      signingPubkey: "0x" + "c1".repeat(64),
    }
    const status = await h.receiver.process({
      content: wire(accepted, { potKind: "group" }),
      senderXmtpAddress: PEER,
    })
    expect(status).toEqual({ status: "accepted", kind: "request-accepted" })
    expect(h.joins[0]).toMatchObject({ joinerTag: "carol", potKind: "group" })
  })

  it("defaults an invite-link join with no potKind to a pot", async () => {
    const h = receiverHarness()
    await h.receiver.process({
      content: {
        kind: "request-accepted",
        requestId: "pot-invite-d1-carol",
        networkId: "aztec-sandbox",
        joinerTag: "carol",
      },
      senderXmtpAddress: PEER,
    })
    expect(h.joins[0].potKind).toBe("pot")
  })

  it("carries a name from the wire through the row to the chat bubble", async () => {
    const h = receiverHarness()
    await h.receiver.process({
      content: wire(invite, { potKind: "group", potName: "  Flat   bills " }),
      senderXmtpAddress: PEER,
    })
    expect(h.added[0].potName).toBe("Flat bills")

    const row = incomingRequestToRow(h.added[0])
    expect(row.potName).toBe("Flat bills")

    const [message] = buildChatMessages(
      { id: "maria", name: "Maria", tag: "maria", addressKind: "aztec-l2" },
      { requests: [{ ...row, contactTag: "maria", direction: "incoming" }] },
    )
    expect(message.potName).toBe("Flat bills")
    expect(potBubbleLabel(message, { outgoing: false, contactName: "Maria" })).toBe(
      "Group invite: Flat bills",
    )
  })

  it("drops an unusable name but still lands the invite", async () => {
    for (const potName of ["   ", "x".repeat(49), 42]) {
      const h = receiverHarness()
      const status = await h.receiver.process({
        content: wire(invite, { potKind: "group", potName }),
        senderXmtpAddress: PEER,
      })
      expect(status).toEqual({ status: "accepted", kind: "request" })
      expect(h.added[0].potName).toBeUndefined()
      expect(h.added[0].potKind).toBe("group")
    }
  })

  it("drops a group invite whose sender is not the tag's published binding", async () => {
    const h = receiverHarness()
    const status = await h.receiver.process({
      content: wire(invite, { potKind: "group" }),
      senderXmtpAddress: "0xsomeoneelse",
    })
    expect(status).toEqual({ status: "ignored", reason: "sender-binding-mismatch" })
    expect(h.added).toHaveLength(0)
  })
})

const roster: PotRoster = {
  memberAddresses: ["0xalice", "0xbob"],
  signerPubkeys: ["0x" + "a1".repeat(64), "0x" + "b1".repeat(64)],
}

const signature: AztecPotSignatureContent = {
  kind: "pot-signature",
  requestId: "pot-sig-1",
  potAddress: POT,
  networkId: "aztec-sandbox",
  proposalHash: "0x" + "22".repeat(32),
  amountsAtomic: ["100", "400"],
  memberIndex: 1,
  senderTag: "bob",
  signature: "0x" + "ab".repeat(64),
}

function ingestHarness(overrides: { valid?: boolean; identity?: { xmtpAddress: string } } = {}) {
  const rows: PotSignatureRow[] = []
  const verified: { salt?: string; potKind: string }[] = []
  const ingest = new PotSignatureIngest(
    {
      addIfAbsent: async (_pot, row) => {
        rows.push(row)
        return { inserted: true }
      },
    },
    { resolvePotRoster: async () => roster },
    {
      verify: async (input) => {
        verified.push({ salt: input.salt, potKind: input.potKind })
        return { valid: overrides.valid ?? true, proposalHash: signature.proposalHash }
      },
    },
    {
      resolveTagIdentity: async () => ({
        xmtpAddress: overrides.identity?.xmtpAddress ?? PEER,
        l2Address: "0xBOB",
      }),
    },
  )
  return { ingest, rows, verified }
}

describe("group payout signatures on the request wire", () => {
  it("verifies against the salt and stores it on the row", async () => {
    const h = ingestHarness()
    const status = await h.ingest.ingest(wire(signature, { salt: SALT, potKind: "group" }), PEER)
    expect(status).toEqual({ status: "accepted", kind: "pot-signature" })
    expect(h.verified[0]).toEqual({ salt: SALT, potKind: "group" })
    expect(h.rows[0].salt).toBe(SALT)
  })

  it("leaves the salt unset for a pot signature", async () => {
    const h = ingestHarness()
    await h.ingest.ingest(signature, PEER)
    expect(h.verified[0]).toEqual({ salt: undefined, potKind: "pot" })
    expect(h.rows[0].salt).toBeUndefined()
  })

  it("drops a salted signature that fails the Schnorr check", async () => {
    const h = ingestHarness({ valid: false })
    const status = await h.ingest.ingest(wire(signature, { salt: SALT, potKind: "group" }), PEER)
    expect(status).toEqual({ status: "ignored", reason: "invalid-pot-signature" })
    expect(h.rows).toHaveLength(0)
  })

  it("drops a salted signature whose sender is not the DM peer", async () => {
    const h = ingestHarness({ identity: { xmtpAddress: "0xsomeoneelse" } })
    const status = await h.ingest.ingest(wire(signature, { salt: SALT, potKind: "group" }), PEER)
    expect(status).toEqual({ status: "ignored", reason: "sender-binding-mismatch" })
    expect(h.rows).toHaveLength(0)
  })
})
