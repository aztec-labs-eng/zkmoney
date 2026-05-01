import { describe, expect, it } from "vitest"
import {
  bridgeGroupKey,
  groupBridgeHistory,
} from "../../../src/backend/bridge/groupBridgeHistory"
import type { ActivityItem, BridgeActivityItem } from "../../../src/backend/bridge/BridgeActivityFeed"
import type { DepositRecord } from "../../../src/backend/deposits/DepositStore"
import type { WithdrawalRecord } from "../../../src/backend/bridge/types"

const ADDR_A = "0xAaAa0000000000000000000000000000000000aa"
const ADDR_B = "0xBbBb0000000000000000000000000000000000bb"
const ADDR_A_LOWER = ADDR_A.toLowerCase()

function deposit(p: Partial<DepositRecord>): BridgeActivityItem {
  return {
    kind: "bridge.deposit",
    record: {
      depositAddress: "0x0" as `0x${string}`,
      l1TxHash: "0x0" as `0x${string}`,
      l1ChainId: 1,
      amount: "1",
      tokenSymbol: "USDC",
      walletAddress: ADDR_A,
      phase: "done",
      startTime: 1000,
      ...p,
    },
  }
}

function withdrawal(p: Partial<WithdrawalRecord>): BridgeActivityItem {
  return {
    kind: "bridge.withdrawal",
    record: {
      localId: "w-1",
      recipient: ADDR_A as `0x${string}`,
      recipientProvenance: "saved-recipient",
      amount: "1",
      tokenSymbol: "USDC",
      phase: "done",
      startTime: 2000,
      ...p,
    },
  }
}

describe("bridgeGroupKey", () => {
  it("composes provider and address with a colon, lowercasing the address", () => {
    expect(bridgeGroupKey("rainbow", ADDR_A)).toBe(`rainbow:${ADDR_A_LOWER}`)
    expect(bridgeGroupKey("metamask", ADDR_A)).toBe(`metamask:${ADDR_A_LOWER}`)
  })

  it("treats empty inputs as 'unknown'", () => {
    expect(bridgeGroupKey("", "")).toBe("unknown:unknown")
  })
})

describe("groupBridgeHistory key shape", () => {
  it("groups by (provider, address); same address from two providers produces two threads", () => {
    const items: BridgeActivityItem[] = [
      deposit({ walletProvider: "rainbow", walletAddress: ADDR_A, startTime: 1 }),
      deposit({ walletProvider: "metamask", walletAddress: ADDR_A, startTime: 2 }),
    ]
    const groups = groupBridgeHistory(items)
    expect(groups).toHaveLength(2)
    const keys = groups.map((g) => g.key).sort()
    expect(keys).toEqual([
      `metamask:${ADDR_A_LOWER}`,
      `rainbow:${ADDR_A_LOWER}`,
    ])
    expect(groups.find((g) => g.key.startsWith("rainbow"))!.provider).toBe("rainbow")
  })

  it("groups deposit + withdrawal with same provider+address into one thread", () => {
    const items: BridgeActivityItem[] = [
      deposit({ walletProvider: "rainbow", walletAddress: ADDR_A, startTime: 1000 }),
      withdrawal({ walletProvider: "rainbow", recipient: ADDR_A as `0x${string}`, startTime: 2000 }),
    ]
    const groups = groupBridgeHistory(items)
    expect(groups).toHaveLength(1)
    expect(groups[0].key).toBe(`rainbow:${ADDR_A_LOWER}`)
    expect(groups[0].items).toHaveLength(2)
  })

  it("legacy records (missing walletProvider) group under 'unknown:<addr>'", () => {
    const items: BridgeActivityItem[] = [
      deposit({ walletProvider: undefined, walletAddress: ADDR_A, startTime: 1 }),
      withdrawal({ walletProvider: undefined, recipient: ADDR_A as `0x${string}`, startTime: 2 }),
    ]
    const groups = groupBridgeHistory(items)
    expect(groups).toHaveLength(1)
    expect(groups[0].key).toBe(`unknown:${ADDR_A_LOWER}`)
    expect(groups[0].provider).toBe("unknown")
  })

  it("explicit 'unknown' provider groups with implicit-undefined provider", () => {
    const items: BridgeActivityItem[] = [
      deposit({ walletProvider: "unknown", walletAddress: ADDR_A, startTime: 1 }),
      deposit({ walletProvider: undefined, walletAddress: ADDR_A, startTime: 2 }),
    ]
    const groups = groupBridgeHistory(items)
    expect(groups).toHaveLength(1)
    expect(groups[0].items).toHaveLength(2)
  })

  it("different addresses with same provider produce different threads", () => {
    const items: BridgeActivityItem[] = [
      deposit({ walletProvider: "rainbow", walletAddress: ADDR_A, startTime: 1 }),
      deposit({ walletProvider: "rainbow", walletAddress: ADDR_B, startTime: 2 }),
    ]
    const groups = groupBridgeHistory(items)
    expect(groups).toHaveLength(2)
  })

  it("address case-insensitivity preserved (lowercased before key construction)", () => {
    const items: BridgeActivityItem[] = [
      deposit({ walletProvider: "rainbow", walletAddress: ADDR_A, startTime: 1 }),
      deposit({ walletProvider: "rainbow", walletAddress: ADDR_A.toLowerCase(), startTime: 2 }),
    ]
    const groups = groupBridgeHistory(items)
    expect(groups).toHaveLength(1)
    expect(groups[0].items).toHaveLength(2)
  })

  it("empty feed returns no groups", () => {
    expect(groupBridgeHistory([])).toEqual([])
  })

  it("ignores non-bridge activity items", () => {
    const items: ActivityItem[] = [
      {
        kind: "paylink",
        sourceId: "paylink-1",
        startTime: 3000,
      },
      deposit({ walletProvider: "rainbow", walletAddress: ADDR_A, startTime: 1 }),
    ]

    const groups = groupBridgeHistory(items)

    expect(groups).toHaveLength(1)
    expect(groups[0].key).toBe(`rainbow:${ADDR_A_LOWER}`)
  })

  it("preserves group label precedence (deposit walletName > withdrawal alias > truncated)", () => {
    const items: BridgeActivityItem[] = [
      withdrawal({
        walletProvider: "rainbow",
        recipient: ADDR_A as `0x${string}`,
        recipientAlias: "Salary Account",
        startTime: 1000,
      }),
      deposit({
        walletProvider: "rainbow",
        walletAddress: ADDR_A,
        walletName: "Rainbow",
        startTime: 2000,
      }),
    ]
    const groups = groupBridgeHistory(items)
    expect(groups).toHaveLength(1)
    expect(groups[0].label).toBe("Rainbow") // deposit name wins
    expect(groups[0].provenance).toBe("deposit-attested")
  })
})
