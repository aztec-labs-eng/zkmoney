/**
 * ActivityFeed + grouping over the withdrawal arm, merged with SIPA deposits.
 * Withdrawals thread under `${walletProvider}:${recipientLower}`; SIPA deposits
 * keep their reserved `sipa:<recipientL2>` namespace. The two sources interleave
 * newest-first in one feed.
 */

import { beforeEach, describe, expect, it } from "vitest"
import type { Address } from "viem"
import { InMemoryStorageAdapter } from "../../__test-helpers__/InMemoryStorageAdapter"
import { resetSingleton } from "../../__test-helpers__/resetSingleton"
import {
  SIPADepositStore,
  type SIPADepositRecord,
} from "../../../src/core/services/deposits/SIPADepositStore"
import { WithdrawalStorage } from "../../../src/core/services/bridge/WithdrawalStorage"
import {
  ActivityFeed,
  isBridgeActivityItem,
} from "../../../src/core/services/bridge/BridgeActivityFeed"
import {
  bridgeGroupKey,
  groupBridgeHistory,
} from "../../../src/core/services/bridge/groupBridgeHistory"
import type { WithdrawalRecord } from "../../../src/core/services/bridge/types"

const SIPA_RECIPIENT = "0x2589c51355cabd0722def6dabd818a309c4a8fc2d4cbc3ce2bf2eaaf59318456"
const L1_RECIPIENT = "0x1234567890abcdef1234567890abcdef12345678" as Address

function resetAll() {
  resetSingleton(ActivityFeed as unknown as { instance: ActivityFeed | null })
  resetSingleton(SIPADepositStore as unknown as { instance: SIPADepositStore | null })
  resetSingleton(WithdrawalStorage as unknown as { instance: WithdrawalStorage | null })
}

function sipaFallback(startTime: number): Omit<SIPADepositRecord, "sipaAddress" | "phase"> {
  return {
    recipientL2Address: SIPA_RECIPIENT,
    messageSecret: "0x" + "11".repeat(32),
    recipientHash: "0x" + "22".repeat(32),
    recoveryAddress: "0xfd9df8ea9d7350063da52e60e7e1b6d78449786a",
    l1ChainId: 11155111,
    amount: "12.5",
    tokenSymbol: "DAI",
    startTime,
  }
}

function withdrawalRecord(
  overrides: Partial<WithdrawalRecord> & { localId: string },
): WithdrawalRecord {
  return {
    recipient: L1_RECIPIENT,
    recipientProvenance: "saved-recipient",
    amount: "5.0",
    tokenSymbol: "DAI",
    phase: "l2_mined",
    startTime: 100,
    ...overrides,
  }
}

async function stores(): Promise<{ sipa: SIPADepositStore; withdrawals: WithdrawalStorage }> {
  resetAll()
  const sipa = SIPADepositStore.get(new InMemoryStorageAdapter())
  const withdrawals = WithdrawalStorage.get(new InMemoryStorageAdapter())
  await sipa.load()
  await withdrawals.load()
  return { sipa, withdrawals }
}

describe("ActivityFeed (withdrawal + SIPA union)", () => {
  beforeEach(resetAll)

  it("interleaves withdrawal and SIPA rows newest-first and notifies on either store changing", async () => {
    const { sipa, withdrawals } = await stores()
    const feed = ActivityFeed.get(sipa, withdrawals)

    const snapshots: unknown[][] = []
    feed.onChanged((items) => snapshots.push(items))

    await sipa.upsert(
      "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" as Address,
      { phase: "claimed" },
      sipaFallback(300),
    )
    await withdrawals.create(withdrawalRecord({ localId: "w1", startTime: 400 }))

    const items = feed.list()
    expect(items.map((i) => i.kind)).toEqual(["bridge.withdrawal", "bridge.sipaDeposit"])
    expect(items.every(isBridgeActivityItem)).toBe(true)
    expect(snapshots.length).toBeGreaterThanOrEqual(2)
  })

  it("keeps working with the SIPA store alone (withdrawal store optional)", async () => {
    resetAll()
    const sipa = SIPADepositStore.get(new InMemoryStorageAdapter())
    await sipa.load()
    const feed = ActivityFeed.get(sipa)
    await sipa.upsert(
      "0xcccccccccccccccccccccccccccccccccccccccc" as Address,
      { phase: "broadcast" },
      sipaFallback(200),
    )
    expect(feed.list().map((i) => i.kind)).toEqual(["bridge.sipaDeposit"])
  })
})

describe("groupBridgeHistory (withdrawal arm)", () => {
  beforeEach(resetAll)

  it("groups withdrawals by (walletProvider, recipient), labels by alias, promotes deposit-attested provenance", async () => {
    const { sipa, withdrawals } = await stores()
    const feed = ActivityFeed.get(sipa, withdrawals)

    await withdrawals.create(
      withdrawalRecord({
        localId: "w1",
        startTime: 100,
        walletProvider: "rainbow",
        recipientProvenance: "deposit-attested",
      }),
    )
    await withdrawals.create(
      withdrawalRecord({
        localId: "w2",
        startTime: 200,
        walletProvider: "rainbow",
        recipientAlias: "My Rainbow",
      }),
    )

    const groups = groupBridgeHistory(feed.list())
    const group = groups.find((g) => g.key === bridgeGroupKey("rainbow", L1_RECIPIENT))
    expect(group).toBeDefined()
    expect(group?.items).toHaveLength(2)
    expect(group?.provider).toBe("rainbow")
    expect(group?.label).toBe("My Rainbow")
    expect(group?.provenance).toBe("deposit-attested")
  })

  it("splits the same recipient across two providers into distinct threads", async () => {
    const { sipa, withdrawals } = await stores()
    const feed = ActivityFeed.get(sipa, withdrawals)

    await withdrawals.create(
      withdrawalRecord({ localId: "w1", startTime: 100, walletProvider: "rainbow" }),
    )
    await withdrawals.create(
      withdrawalRecord({ localId: "w2", startTime: 200, walletProvider: "metamask" }),
    )

    const groups = groupBridgeHistory(feed.list())
    expect(groups).toHaveLength(2)
    expect(groups.some((g) => g.key === bridgeGroupKey("rainbow", L1_RECIPIENT))).toBe(true)
    expect(groups.some((g) => g.key === bridgeGroupKey("metamask", L1_RECIPIENT))).toBe(true)
  })

  it("falls back to unknown provider + truncated-hex label for a provider-less pasted recipient", async () => {
    const { sipa, withdrawals } = await stores()
    const feed = ActivityFeed.get(sipa, withdrawals)

    await withdrawals.create(withdrawalRecord({ localId: "w1", startTime: 100 }))

    const groups = groupBridgeHistory(feed.list())
    const group = groups.find((g) => g.key === bridgeGroupKey("unknown", L1_RECIPIENT))
    expect(group).toBeDefined()
    expect(group?.provenance).toBe("saved-recipient")
    expect(group?.label).toBe("0x1234…5678")
  })
})
