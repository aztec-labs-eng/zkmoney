// @vitest-environment node
/**
 * Pots that save, in the browser: which pots save at all, how a member's add reaches the pot, and
 * how the pot's arrivals and earnings are kept.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { EthAddress } from "@aztec/foundation/eth-address"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { potEscrowNonce } from "@obsidion/sdk"

const SHARE = 10n ** 18n
const POT = AztecAddress.fromStringUnsafe("0x" + "07".repeat(32))
const SALT = Fr.random()
const MSK = Fr.random()
const SAVINGS = {
  portal: "0x" + "5a".repeat(20),
  token: "0x" + "da".repeat(20),
  l2Token: "0x" + "2b".repeat(32),
  plainWithdrawalExecutor: "0x" + "5e".repeat(20),
}

const h = vi.hoisted(() => ({
  frozen: false,
  savings: undefined as unknown,
  store: new Map<string, string>(),
  moveToPot: vi.fn(async () => ({})),
  source: true,
  params: {} as Record<string, unknown>,
  landPotPaid: vi.fn(),
  refreshBalance: vi.fn(),
  activity: new Map<string, Record<string, unknown>>(),
  receiptLogs: [] as { address: string; topics: string[] }[],
}))

vi.mock("../src/platform/storage/walletStorage", () => ({
  walletStorage: {
    getItem: (k: string) => h.store.get(k) ?? null,
    setItem: (k: string, v: string) => void h.store.set(k, v),
    removeItem: (k: string) => void h.store.delete(k),
    onCommit: () => () => {},
  },
}))
vi.mock("../src/config/env", () => ({ getConfig: () => ({ l1ChainId: 1, network: "sandbox" }) }))
vi.mock("../src/config/oxideTuple", () => ({
  getOxideTuple: async () => ({ portal: "0x" + "71".repeat(20) }),
  l1PublicClient: () => ({
    readContract: async () => h.frozen,
    getBlockNumber: async () => 1000n,
    getBlock: async () => ({ timestamp: 1_700_000_000n }),
    getTransactionReceipt: async () => ({ logs: h.receiptLogs }),
  }),
}))
vi.mock("../src/features/savings/savingsGateway", () => ({
  getSavingsTuple: async () => h.savings,
  connectSavingsSigner: vi.fn(),
  activeSavingsSource: () => (h.source ? { moveToPot: h.moveToPot, quote: vi.fn() } : undefined),
}))
vi.mock("../src/platform/auth/useAuthenticator", () => ({
  getAuthService: () => ({ getSecretKey: async () => MSK }),
}))
vi.mock("../src/features/paylink/splitLink", () => ({
  decodeSplitFragment: () => h.params,
  splitMemberIndex: () => 1,
  ownPotKeyMatches: async () => true,
  WRONG_POT_KEY: "This pot has the wrong key for you.",
  potActivityStore: () => ({
    add: async (record: { id: string }) => {
      if (!h.activity.has(record.id)) h.activity.set(record.id, record)
    },
  }),
}))
vi.mock("../src/features/paylink/potRoster", () => ({
  paylinkEscrowAddress: async () => POT,
}))
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  PaylinkService: class {
    async splitArrivalCommitments() {
      return { pot: POT, commitments: [Fr.random(), Fr.random()], salts: [Fr.random(), SALT] }
    }
  },
  ContractService: {
    getInstance: () => ({ getContractAddress: async () => AztecAddress.fromBigIntUnsafe(0xdan) }),
  },
}))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  resolveSkyFactory: async () => ({ address: "0x" + "fa".repeat(20), dai: "0x" + "da".repeat(20) }),
  landPotPaid: (args: unknown) => h.landPotPaid(args),
  WalletSyncCoordinator: { refreshBalance: () => h.refreshBalance() },
}))

const sync = await import("../src/features/paylink/potSavingsSync")

const deps = {
  account: { getAddress: () => AztecAddress.fromBigIntUnsafe(2n) },
} as unknown as Parameters<typeof sync.addToSavingPot>[0]

beforeEach(() => {
  h.frozen = false
  h.savings = SAVINGS
  h.store.clear()
  h.activity.clear()
  h.receiptLogs = []
  h.moveToPot.mockClear()
  h.source = true
  h.params = {
    name: "Flights",
    potToken: AztecAddress.fromStringUnsafe(SAVINGS.l2Token),
    potArrivalPortal: EthAddress.fromString(SAVINGS.portal),
  }
})

describe("which pots save", () => {
  it("saves into the profile's sUSDS portal unless it is frozen or missing", async () => {
    const choice = await sync.potSavingsChoice()
    expect(choice?.token.toString()).toBe(SAVINGS.l2Token)
    expect(choice?.arrivalPortal.toString()).toBe(SAVINGS.portal)
  })

  it("makes a DAI pot where the profile has no Sky deployment", async () => {
    h.savings = undefined
    vi.resetModules()
    const fresh = await import("../src/features/paylink/potSavingsSync")
    expect(await fresh.potSavingsChoice()).toBeUndefined()
  })

  it("makes a DAI pot while the sUSDS portal is frozen", async () => {
    h.frozen = true
    expect(await sync.potSavingsChoice()).toBeUndefined()
  })

  it("tells a pot that saves from a DAI pot by its arrival portal", () => {
    expect(sync.potSaves({ potArrivalPortal: EthAddress.fromString(SAVINGS.portal) })).toBe(true)
    expect(sync.potSaves({ potArrivalPortal: EthAddress.ZERO })).toBe(false)
    expect(sync.potSaves({})).toBe(false)
  })
})

describe("adding to a pot that saves", () => {
  it("moves the member's DAI into the pot under their arrival salt and the pot's own nonces", async () => {
    await sync.addToSavingPot(deps, "frag", 50n * SHARE)
    await sync.addToSavingPot(deps, "frag", 20n * SHARE)
    const [first, second] = h.moveToPot.mock.calls as unknown as [
      { potAddress: string; memberIndex: number; arrivalSalt: Fr; nonce: string; name: string },
      bigint,
    ][]
    expect(first![0]).toMatchObject({ potAddress: POT.toString(), memberIndex: 1, name: "Flights" })
    expect(first![0].arrivalSalt.equals(SALT)).toBe(true)
    expect(first![0].nonce).toBe(potEscrowNonce(MSK, POT, 1, 0))
    expect(second![0].nonce).toBe(potEscrowNonce(MSK, POT, 1, 1))
    expect(first![1]).toBe(50n * SHARE)
  })

  it("refuses a pot made on another profile's tokens", async () => {
    h.params = { ...h.params, potToken: AztecAddress.fromStringUnsafe("0x" + "0c".repeat(32)) }
    await expect(sync.addToSavingPot(deps, "frag", SHARE)).rejects.toThrow(
      "Made with another version.",
    )
    expect(h.moveToPot).not.toHaveBeenCalled()
  })
})

describe("arrivals and earnings", () => {
  const empty = {
    scanFrom: "0",
    pending: [],
    seen: [],
    basisShares: "0",
    basisCost: "0",
  }
  const arrival = (leafIndex: bigint, amount: bigint) => ({ memberIndex: 0, leafIndex, amount })

  it("adds new arrivals once, even when a rescan finds them again", () => {
    const once = sync.foldArrivals(empty, [arrival(1n, 8n * SHARE)], 10n, SHARE)
    const again = sync.foldArrivals(once, [arrival(1n, 8n * SHARE), arrival(2n, SHARE)], 12n, SHARE)
    expect(again.pending.map((a) => a.leafIndex)).toEqual(["1", "2"])
    expect(again.scanFrom).toBe("12")
    expect(again.basisShares).toBe((9n * SHARE).toString())
  })

  it("counts what the shares held earned at their average cost", () => {
    // 80 shares seen at 1.00 and 20 at 1.50: an average cost of 1.10 a share.
    const state = sync.foldArrivals(
      sync.foldArrivals(empty, [arrival(1n, 80n * SHARE)], 1n, SHARE),
      [arrival(2n, 20n * SHARE)],
      2n,
      (3n * SHARE) / 2n,
    )
    h.store.set(`webwallet.pot.arrivals.${POT.toString()}`, JSON.stringify(state))
    // 100 shares at 1.25 are worth 125; they cost 110.
    expect(sync.potEarned(POT.toString(), 100n * SHARE, (5n * SHARE) / 4n)).toBe(15n * SHARE)
    // Below cost there is nothing earned to show.
    expect(sync.potEarned(POT.toString(), 100n * SHARE, SHARE)).toBe(0n)
  })
})

describe("payments from pots this wallet is not in", () => {
  it("keeps a pot-paid message once, and claims it once its escrow has run", async () => {
    const content = {
      kind: "pot-paid",
      requestId: "r1",
      networkId: "aztec-sandbox",
      portal: "0x" + "71".repeat(20),
      escrow: "0x" + "ee".repeat(20),
      nonce: "0x" + "01".repeat(32),
      salt: Fr.random().toString(),
      recoverySalt: Fr.random().toString(),
      amountAtomic: "5",
      senderTag: "maya",
    } as Parameters<typeof sync.recordPotPaid>[0]
    expect(await sync.recordPotPaid(content)).toBe(true)
    expect(await sync.recordPotPaid(content)).toBe(false)

    h.landPotPaid.mockResolvedValueOnce({ claimed: [], landed: [], scanFrom: 1010n })
    await sync.claimPotPaid(deps)
    expect(h.landPotPaid).toHaveBeenLastCalledWith(
      expect.objectContaining({ fromBlock: 900n, recipient: deps.account.getAddress() }),
    )
    expect(h.refreshBalance).not.toHaveBeenCalled()

    h.landPotPaid.mockResolvedValueOnce({
      claimed: ["7"],
      landed: [{ inboxIndex: 7n, amount: 5n * SHARE, txHash: "0xab", blockNumber: 1015n }],
      scanFrom: 1020n,
    })
    await sync.claimPotPaid(deps)
    expect(h.landPotPaid).toHaveBeenLastCalledWith(expect.objectContaining({ fromBlock: 1010n }))
    expect(h.refreshBalance).toHaveBeenCalledOnce()
    // The balance rose, so the feed gets a row for it.
    expect([...h.activity.values()]).toEqual([
      {
        kind: "payout",
        id: `payout:${content.portal}:7`,
        at: 1_700_000_000_000,
        amount: (5n * SHARE).toString(),
        txHash: "0xab",
        reason: "pay",
      },
    ])

    await sync.claimPotPaid(deps)
    expect(h.landPotPaid).toHaveBeenCalledTimes(2)
  })
})

describe("adds from Ethereum to a pot that saves", () => {
  const ESCROW = "0x" + "e5".repeat(20)
  const arrival = (leafIndex: bigint) => ({
    memberIndex: 1,
    leafIndex,
    amount: 10n * SHARE,
    txHash: `0x${leafIndex.toString(16).padStart(64, "0")}` as `0x${string}`,
    blockNumber: 50n,
  })

  it("records an arrival that ran this member's own deposit address, at the share price", async () => {
    h.receiptLogs = [
      {
        address: "0x" + "da".repeat(20),
        topics: ["0xddf2", `0x${ESCROW.slice(2).padStart(64, "0")}`],
      },
    ]
    await sync.notePotEthAdds([arrival(3n)], {
      potAddress: POT.toString(),
      fragment: "frag",
      potName: "Flights",
      escrows: [ESCROW as `0x${string}`],
      sharePrice: (11n * SHARE) / 10n,
    })
    expect([...h.activity.values()]).toEqual([
      expect.objectContaining({
        kind: "ethAdd",
        potName: "Flights",
        fragment: "frag",
        escrow: ESCROW,
        amount: (11n * SHARE).toString(),
        at: 1_700_000_000_000,
      }),
    ])
  })

  it("leaves an add from Main to its move's row", async () => {
    h.receiptLogs = [{ address: "0x" + "da".repeat(20), topics: ["0xddf2"] }]
    await sync.notePotEthAdds([arrival(4n)], {
      potAddress: POT.toString(),
      fragment: "frag",
      escrows: [ESCROW as `0x${string}`],
      sharePrice: SHARE,
    })
    expect(h.activity.size).toBe(0)
  })
})
