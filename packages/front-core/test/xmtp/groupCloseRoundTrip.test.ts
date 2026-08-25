// @vitest-environment node
import { describe, expect, it } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { AztecPaymentRequestContent, AztecPotSignatureContent } from "@obsidion/sdk"
import {
  computeGroupProposalHash,
  derivePotSigningPubkey,
  encodePotPubkey,
  groupPayoutFromRosterAmounts,
  groupPayoutToRosterAmounts,
  signGroupProposal,
  verifyGroupSignature,
} from "@obsidion/sdk"
import type { GroupStatus } from "@obsidion/core/types"
import {
  PotSignatureIngest,
  RequestBroadcaster,
  proRataClose,
  type IXmtpSender,
  type PotSignatureRow,
  type PotSignatureVerifier,
} from "../../src/index.js"

const CHAIN_ID = new Fr(31337n)
const VERSION = new Fr(1n)
const SALT = "0x0a" + "5a".repeat(31)
const PEER = "0xpeerbob"
const MEMBER_COUNT = 3
const MEMBER_INDEX = 1

const group: GroupStatus = {
  memberCount: MEMBER_COUNT,
  mode: "multisig",
  threshold: 2,
  tokenAddress: "0x" + "aa".repeat(32),
  closed: false,
  balance: 600n,
  contributions: [
    { memberIndex: 0, amount: 100n },
    { memberIndex: 1, amount: 200n },
    { memberIndex: 2, amount: 300n },
  ],
  payouts: [],
}

/** Captures the one message the broadcaster ships. */
function captureSender(): { xmtp: IXmtpSender; sent: AztecPaymentRequestContent[] } {
  const sent: AztecPaymentRequestContent[] = []
  return {
    sent,
    xmtp: {
      canMessage: async (addresses) => Object.fromEntries(addresses.map((a) => [a, true])),
      sendTransfer: async () => "unused",
      sendRequest: async (_peer, content) => {
        sent.push(content)
        return "msg-1"
      },
    },
  }
}

/**
 * The real verifier: rebuild the canonical payout from the roster-ordered wire form, hash it with
 * lane A's `computeGroupProposalHash`, and Schnorr-check it. Anything the wire drops shows up here
 * as a hash that does not match.
 */
function realVerifier(groupAddress: AztecAddress): PotSignatureVerifier {
  return {
    verify: async (input) => {
      const payout = groupPayoutFromRosterAmounts(
        input.amountsAtomic.map((a) => BigInt(a)),
        input.salt!,
        input.closesGroup,
      )
      const valid = await verifyGroupSignature({
        pubkey: input.pubkey,
        groupAddress,
        chainId: CHAIN_ID,
        version: VERSION,
        payout,
        signature: input.signature,
      })
      return { valid, proposalHash: computeGroupProposalHash(payout) }
    },
  }
}

function ingestFor(groupAddress: AztecAddress, pubkey: string) {
  const rows: PotSignatureRow[] = []
  const ingest = new PotSignatureIngest(
    {
      addIfAbsent: async (_escrow, row) => {
        rows.push(row)
        return { inserted: true }
      },
    },
    {
      resolvePotRoster: async () => ({
        memberAddresses: ["0xalice", "0xbob", "0xcarol"],
        signerPubkeys: ["0x" + "a1".repeat(64), pubkey, "0x" + "c1".repeat(64)],
      }),
    },
    realVerifier(groupAddress),
    { resolveTagIdentity: async () => ({ xmtpAddress: PEER, l2Address: "0xBOB" }) },
  )
  return { ingest, rows }
}

describe("group close proposal round-trip", () => {
  it("signs, broadcasts, ingests, verifies and stores a close", async () => {
    const masterSecret = Fr.random()
    const pubkey = encodePotPubkey(await derivePotSigningPubkey(masterSecret))
    const groupAddress = await AztecAddress.random()
    const payout = proRataClose(group, SALT)
    expect(payout.close).toBe(true)

    const { signature, proposalHash } = await signGroupProposal({
      masterSecret,
      groupAddress,
      chainId: CHAIN_ID,
      version: VERSION,
      payout,
    })

    const sender = captureSender()
    const status = await new RequestBroadcaster(sender.xmtp).broadcastPotSignature({
      recipientXmtpAddress: PEER,
      potAddress: groupAddress.toString(),
      networkId: "aztec-sandbox",
      proposalHash,
      amountsAtomic: groupPayoutToRosterAmounts(payout, MEMBER_COUNT),
      memberIndex: MEMBER_INDEX,
      senderTag: "bob",
      signature,
      salt: SALT,
      closesGroup: payout.close,
      potKind: "group",
    })
    expect(status).toEqual({ status: "sent", messageId: "msg-1" })

    const content = sender.sent[0] as AztecPotSignatureContent
    expect(content.closesGroup).toBe(true)
    expect(content.salt).toBe(SALT)
    expect(content.potKind).toBe("group")

    const h = ingestFor(groupAddress, pubkey)
    expect(await h.ingest.ingest(content, PEER)).toEqual({
      status: "accepted",
      kind: "pot-signature",
    })
    expect(h.rows[0]).toMatchObject({
      proposalHash,
      salt: SALT,
      closesGroup: true,
      memberIndex: MEMBER_INDEX,
      signature,
    })
  })

  it("recomputes the wire proposal hash byte-for-byte", async () => {
    const payout = proRataClose(group, SALT)
    const rebuilt = groupPayoutFromRosterAmounts(
      groupPayoutToRosterAmounts(payout, MEMBER_COUNT),
      SALT,
      true,
    )
    expect(computeGroupProposalHash(rebuilt)).toBe(computeGroupProposalHash(payout))
  })

  it("refuses a payout signature replayed as a close", async () => {
    const masterSecret = Fr.random()
    const pubkey = encodePotPubkey(await derivePotSigningPubkey(masterSecret))
    const groupAddress = await AztecAddress.random()

    // Signed over the very same legs and salt, but as a payout.
    const asPayout = { ...proRataClose(group, SALT), close: false }
    const signed = await signGroupProposal({
      masterSecret,
      groupAddress,
      chainId: CHAIN_ID,
      version: VERSION,
      payout: asPayout,
    })

    const asClose: AztecPotSignatureContent = {
      kind: "pot-signature",
      requestId: "pot-sig-close",
      potAddress: groupAddress.toString() as `0x${string}`,
      networkId: "aztec-sandbox",
      // The close's own hash — a receiver that ignored `closesGroup` would accept this.
      proposalHash: computeGroupProposalHash({ ...asPayout, close: true }),
      amountsAtomic: groupPayoutToRosterAmounts(asPayout, MEMBER_COUNT).map((a) => a.toString()),
      salt: SALT,
      closesGroup: true,
      potKind: "group",
      memberIndex: MEMBER_INDEX,
      senderTag: "bob",
      signature: signed.signature,
    }

    expect(signed.proposalHash).not.toBe(asClose.proposalHash)
    const h = ingestFor(groupAddress, pubkey)
    expect(await h.ingest.ingest(asClose, PEER)).toEqual({
      status: "ignored",
      reason: "invalid-pot-signature",
    })
    expect(h.rows).toHaveLength(0)
  })
})
