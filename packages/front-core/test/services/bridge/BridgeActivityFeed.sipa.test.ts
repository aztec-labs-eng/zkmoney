/**
 * ActivityFeed three-store union + SIPA grouping. The SIPA store is an
 * additive third source: a feed wired without it keeps the legacy two-store
 * behavior, and SIPA items group under the recipient's own identity
 * (`sipa:<recipientL2>`) instead of a linked-wallet thread.
 */

import { beforeEach, describe, expect, it } from "vitest"
import type { Address } from "viem"
import { InMemoryStorageAdapter } from "../../__test-helpers__/InMemoryStorageAdapter"
import { resetSingleton } from "../../__test-helpers__/resetSingleton"
import {
  DepositStorage,
  type DepositRecord,
} from "../../../src/core/services/deposits/DepositStorage"
import {
  SIPADepositStore,
  type SIPADepositRecord,
} from "../../../src/core/services/deposits/SIPADepositStore"
import { WithdrawalStorage } from "../../../src/core/services/bridge/WithdrawalStorage"
import type { WithdrawalRecord } from "../../../src/core/services/bridge/types"
import { ActivityFeed } from "../../../src/core/services/bridge/BridgeActivityFeed"
import {
  bridgeGroupKey,
  groupBridgeHistory,
} from "../../../src/core/services/bridge/groupBridgeHistory"

const RECIPIENT = "0x2589c51355cabd0722def6dabd818a309c4a8fc2d4cbc3ce2bf2eaaf59318456"
const WALLET = "0x1111111111111111111111111111111111111111"

function resetAll() {
  resetSingleton(ActivityFeed as unknown as { instance: ActivityFeed | null })
  resetSingleton(DepositStorage as unknown as { instance: DepositStorage | null })
  resetSingleton(WithdrawalStorage as unknown as { instance: WithdrawalStorage | null })
  resetSingleton(SIPADepositStore as unknown as { instance: SIPADepositStore | null })
}

function makeStores() {
  resetAll()
  return {
    deposits: DepositStorage.get(new InMemoryStorageAdapter()),
    withdrawals: WithdrawalStorage.get(new InMemoryStorageAdapter()),
    sipaDeposits: SIPADepositStore.get(new InMemoryStorageAdapter()),
  }
}

function legacyDeposit(startTime: number): DepositRecord {
  return {
    depositAddress: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    l1TxHash: `0x${"ab".repeat(32)}`,
    l1ChainId: 11155111,
    amount: "5",
    tokenSymbol: "USDC",
    walletAddress: WALLET,
    walletProvider: "rainbow",
    walletName: "Rainbow",
    phase: "done",
    startTime,
  } as DepositRecord
}

function withdrawal(startTime: number): WithdrawalRecord {
  return {
    localId: `wdraw_${startTime}`,
    recipient: WALLET,
    walletProvider: "rainbow",
    amount: "3",
    tokenSymbol: "USDC",
    phase: "done",
    startTime,
  } as unknown as WithdrawalRecord
}

function sipaFallback(startTime: number): Omit<SIPADepositRecord, "sipaAddress" | "phase"> {
  return {
    recipientL2Address: RECIPIENT,
    messageSecret: "0x" + "11".repeat(32),
    recipientHash: "0x" + "22".repeat(32),
    recoveryAddress: "0xfd9df8ea9d7350063da52e60e7e1b6d78449786a",
    l1ChainId: 11155111,
    amount: "12.5",
    tokenSymbol: "USDC",
    startTime,
  }
}

describe("ActivityFeed with the SIPA store", () => {
  beforeEach(resetAll)

  it("merges all three stores newest-first and notifies on SIPA changes", async () => {
    const { deposits, withdrawals, sipaDeposits } = makeStores()
    const feed = ActivityFeed.get(deposits, withdrawals, sipaDeposits)

    const snapshots: unknown[][] = []
    feed.onChanged((items) => snapshots.push(items))

    await deposits.upsert(
      legacyDeposit(100).depositAddress as Address,
      { phase: "done" },
      legacyDeposit(100),
    )
    await withdrawals.create(withdrawal(200))
    await sipaDeposits.upsert(
      "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" as Address,
      { phase: "broadcast" },
      sipaFallback(300),
    )

    const items = feed.list()
    expect(items.map((item) => item.kind)).toEqual([
      "bridge.sipaDeposit",
      "bridge.withdrawal",
      "bridge.deposit",
    ])
    expect(snapshots.length).toBeGreaterThanOrEqual(3)
  })

  it("stays a two-store feed when constructed without the SIPA store", async () => {
    const { deposits, withdrawals, sipaDeposits } = makeStores()
    resetSingleton(ActivityFeed as unknown as { instance: ActivityFeed | null })
    const feed = ActivityFeed.get(deposits, withdrawals)

    await sipaDeposits.upsert(
      "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" as Address,
      { phase: "broadcast" },
      sipaFallback(300),
    )
    expect(feed.list()).toHaveLength(0)
  })
})

describe("groupBridgeHistory with SIPA items", () => {
  beforeEach(resetAll)

  it("groups SIPA deposits under sipa:<recipient>, labeled by the newest resolved name", async () => {
    const { deposits, withdrawals, sipaDeposits } = makeStores()
    const feed = ActivityFeed.get(deposits, withdrawals, sipaDeposits)

    await deposits.upsert(
      legacyDeposit(100).depositAddress as Address,
      { phase: "done" },
      legacyDeposit(100),
    )
    await sipaDeposits.upsert(
      "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" as Address,
      { phase: "claimed" },
      sipaFallback(300),
    )
    await sipaDeposits.upsert(
      "0xcccccccccccccccccccccccccccccccccccccccc" as Address,
      { phase: "broadcast", resolvedName: "alice.oxidedev.eth" },
      sipaFallback(400),
    )

    const groups = groupBridgeHistory(feed.list())
    expect(groups).toHaveLength(2)

    const sipaGroup = groups.find((g) => g.key === bridgeGroupKey("sipa", RECIPIENT))
    expect(sipaGroup).toBeDefined()
    expect(sipaGroup?.items).toHaveLength(2)
    expect(sipaGroup?.provider).toBe("sipa")
    expect(sipaGroup?.provenance).toBe("sipa-recipient")
    expect(sipaGroup?.label).toBe("alice.oxidedev.eth")

    // the linked-wallet thread is untouched by the SIPA re-keying
    const walletGroup = groups.find((g) => g.key === bridgeGroupKey("rainbow", WALLET))
    expect(walletGroup?.provenance).toBe("deposit-attested")
    expect(walletGroup?.label).toBe("Rainbow")
  })
})
