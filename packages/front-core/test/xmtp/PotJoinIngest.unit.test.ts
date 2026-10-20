import { describe, expect, it } from "vitest"
import { buildPotJoin, type AztecPotJoinContent } from "@obsidion/sdk"
import { PotJoinIngest, type PotJoinVerifier } from "../../src/xmtp/PotJoinIngest"
import { PotJoinStore } from "../../src/core/storages/PotJoinStore"
import type { PotRoster } from "../../src/xmtp/PotSignatureIngest"
import { InMemoryStorageAdapter } from "../__test-helpers__/InMemoryStorageAdapter"

const POT = "0x" + "11".repeat(32)
const PEER = "0xpeerbob"
const MEMBERS = ["0x" + "a0".repeat(32), "0x" + "b0".repeat(32)]
const roster: PotRoster = {
  memberAddresses: MEMBERS,
  signerPubkeys: ["0x" + "a1".repeat(64), "0x" + "b1".repeat(64)],
}
const content = buildPotJoin({
  potAddress: POT,
  networkId: "aztec-sandbox",
  memberIndex: 1,
  member: MEMBERS[1]!,
  l1Account: "0x" + "be".repeat(20),
  senderTag: "bob",
  signature: "0x" + "ab".repeat(64),
}) as AztecPotJoinContent

function harness(verify: PotJoinVerifier["verify"] = async () => true) {
  const store = new PotJoinStore(new InMemoryStorageAdapter())
  const verified: unknown[] = []
  const lookups: string[] = []
  const ingest = new PotJoinIngest(
    store,
    { resolvePotRoster: async (address) => (address === POT ? roster : null) },
    {
      verify: async (input) => {
        verified.push(input)
        return verify(input)
      },
    },
    {
      resolveTagIdentity: async (tag) => (
        lookups.push(tag), { xmtpAddress: PEER, l2Address: MEMBERS[1] }
      ),
    },
  )
  return { store, ingest, verified, lookups }
}

describe("PotJoinIngest", () => {
  it("stores a valid attestation once per slot; the pot opens when every slot has one", async () => {
    const { store, ingest, verified } = harness()
    expect(await ingest.ingest(content, [PEER])).toEqual({ status: "accepted", kind: "pot-join" })
    expect(verified[0]).toMatchObject({ pubkey: roster.signerPubkeys[1], memberIndex: 1 })
    expect(await ingest.ingest(content, [PEER])).toEqual({ status: "duplicate" })
    const rows = await store.list(POT)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ memberIndex: 1, l1Account: "0x" + "be".repeat(20) })
    expect(await store.complete(POT, 2)).toBe(false)
    await store.addIfAbsent(POT, { ...rows[0]!, memberIndex: 0, member: MEMBERS[0]!, mine: true })
    expect(await store.complete(POT, 2)).toBe(true)
  })

  it("refuses an unknown pot, a member that is not the slot's, a bad binding or a bad signature", async () => {
    const { ingest } = harness()
    expect(await ingest.ingest({ ...content, potAddress: "0x" + "99".repeat(32) }, [PEER])).toEqual(
      {
        status: "ignored",
        reason: "unknown-pot",
      },
    )
    expect(await ingest.ingest({ ...content, member: MEMBERS[0]! }, [PEER])).toEqual({
      status: "ignored",
      reason: "invalid-pot-join",
    })
    expect(await ingest.ingest(content, ["0xsomeoneelse"])).toEqual({
      status: "ignored",
      reason: "sender-binding-mismatch",
    })
    expect(await harness(async () => false).ingest.ingest(content, [PEER])).toEqual({
      status: "ignored",
      reason: "invalid-pot-join",
    })
    expect(
      await harness(async () => {
        throw new Error("chain not readable")
      }).ingest.ingest(content, [PEER]),
    ).toEqual({ status: "deferred", reason: "pot-verifier-unavailable" })
  })
})

describe("PotJoinIngest — this wallet's own join from its other device", () => {
  const own = { tag: "bob", l2Address: MEMBERS[1]! }
  const ALICE_PEER = "0xpeeralice"

  it("stores it as mine with no registry read, and the signing device sees a duplicate", async () => {
    const { store, ingest, lookups, verified } = harness()
    expect(await ingest.ingest(content, [ALICE_PEER], own)).toEqual({
      status: "accepted",
      kind: "pot-join",
    })
    expect(lookups).toEqual([])
    expect(verified[0]).toMatchObject({ pubkey: roster.signerPubkeys[1] })
    const [row] = await store.list(POT)
    expect(row).toMatchObject({ memberIndex: 1, member: MEMBERS[1], mine: true })
    expect(row!.senderTag).toBeUndefined()
    expect(await ingest.ingest(content, [ALICE_PEER], own)).toEqual({ status: "duplicate" })
  })

  it("refuses a slot that is not this wallet's, and a bad signature", async () => {
    expect(
      await harness().ingest.ingest(content, [ALICE_PEER], { tag: "bob", l2Address: MEMBERS[0]! }),
    ).toEqual({ status: "ignored", reason: "sender-binding-mismatch" })
    expect(await harness(async () => false).ingest.ingest(content, [ALICE_PEER], own)).toEqual({
      status: "ignored",
      reason: "invalid-pot-join",
    })
  })

  it("takes the peer path for a tag that is not this wallet's", async () => {
    const { ingest, lookups } = harness()
    expect(
      await ingest.ingest(content, [ALICE_PEER], { tag: "carol", l2Address: MEMBERS[1]! }),
    ).toEqual({ status: "ignored", reason: "sender-binding-mismatch" })
    expect(lookups).toEqual(["bob"])
  })
})
