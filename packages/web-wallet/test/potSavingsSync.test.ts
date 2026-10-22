// @vitest-environment node
/**
 * Pots that save, in the browser: which pots save at all, how a member's add reaches the pot, its
 * L1 deposit addresses (a fresh one per deposit, broadcast again when needed, found again after a
 * restore), and how the pot's arrivals and earnings are kept.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { EthAddress } from "@aztec/foundation/eth-address"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { payoutTicketToWire, potEscrowNonce, type PotOutLeg } from "@obsidion/sdk"
import { buildPotPayoutTicket } from "@obsidion/front-core"

const SHARE = 10n ** 18n
const POT = AztecAddress.fromStringUnsafe("0x" + "07".repeat(32))
const SALT = Fr.random()
const COMMITMENT = Fr.random()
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
  balances: new Map<string, bigint>(),
  broadcast: vi.fn(async () => "0xbroadcast"),
  find: vi.fn(),
  tags: [] as (string | null)[],
  resolve: vi.fn(),
  ticketRows: [] as { memberIndex: number; ticket: unknown }[],
  potPaid: vi.fn(async () => undefined),
  member: 1,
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
    readContract: async ({ functionName, args }: { functionName: string; args?: string[] }) =>
      functionName === "balanceOf" ? h.balances.get(args![0]!.toLowerCase()) ?? 0n : h.frozen,
    getBlockNumber: async () => 1000n,
    getCode: async () => "0x",
    getBlock: async () => ({ timestamp: 1_700_000_000n }),
    getTransactionReceipt: async () => ({ logs: h.receiptLogs }),
  }),
}))
vi.mock("../src/features/deposit/sipaGateway", () => ({
  getSipaDepositGateway: () => ({ broadcastOperations: h.broadcast }),
}))
vi.mock("../src/features/withdraw/withdrawGateway", () => ({
  ownSwapRecoverer: async () => ({ account: "0x" + "ac".repeat(20), secret: "0x01" }),
  withdrawalOptions: async () => ({ portal: {} }),
}))
vi.mock("../src/features/savings/savingsGateway", () => ({
  getSavingsTuple: async () => h.savings,
  connectSavingsSigner: vi.fn(),
  activeSavingsSource: () =>
    h.source
      ? { moveToPot: h.moveToPot, quote: async () => ({ escrowTip: SHARE / 10n, fee: 0n }) }
      : undefined,
}))
vi.mock("../src/platform/auth/useAuthenticator", () => ({
  getAuthService: () => ({ getSecretKey: async () => MSK }),
}))
vi.mock("../src/features/paylink/splitLink", () => ({
  decodeSplitFragment: () => h.params,
  splitMemberIndex: () => h.member,
  ownPotKeyMatches: async () => true,
  potJoinStore: () => ({ list: async () => [] }),
  WRONG_POT_KEY: "This pot has the wrong key for you.",
  potActivityStore: () => ({
    add: async (record: { id: string }) => {
      if (!h.activity.has(record.id)) h.activity.set(record.id, record)
    },
  }),
}))
vi.mock("../src/features/paylink/potRoster", () => ({
  paylinkEscrowAddress: async () => POT,
  rosterTags: async () => h.tags,
  chainBinding: async () => ({ chainId: new Fr(31337n), version: new Fr(1n) }),
}))
vi.mock("../src/features/contacts/registryResolution", () => ({
  resolveTagViaRegistry: (tag: string) => h.resolve(tag),
}))
vi.mock("../src/features/contacts/requestActions", () => ({
  resolveXmtpAddress: async (tag: string) => `xmtp:${tag}`,
}))
vi.mock("../src/features/identity/walletIdentity", () => ({
  loadWalletIdentity: () => ({ handle: "joe" }),
}))
vi.mock("../src/platform/xmtp/xmtpLifecycle", () => ({
  getRequestBroadcaster: () => ({ broadcastPotPaid: h.potPaid }),
}))
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  PaylinkService: class {
    async splitArrivalCommitments() {
      return { pot: POT, commitments: [COMMITMENT, COMMITMENT], salts: [Fr.random(), SALT] }
    }
    async getSplitLinkStatus() {
      return { ended: null, slots: [0n, 0n] }
    }
    async creditedSplitArrivals() {
      return []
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
  findPotDepositEscrows: (args: unknown) => h.find(args),
  PotTicketStore: { get: () => ({ list: async () => h.ticketRows, add: async () => {} }) },
  ticketNeedsRefresh: () => false,
  getActiveNetworkId: () => "aztec-sandbox",
  quoteSavingsMove: async (_deps: unknown, _direction: string, amount: bigint) => ({
    escrowTip: SHARE / 10n,
    releaseTip: SHARE / 10n,
    sourceCut: 0n,
    arrivalCut: 0n,
    fee: SHARE / 5n,
    net: amount,
  }),
  readSavingsVault: async () => "0x" + "5b".repeat(20),
  readSavingsPrice: async () => ({ sharePrice: SHARE, apy: 0 }),
  scanPotArrivals: async () => ({ arrivals: [], scanFrom: 1000n }),
  potPayoutKeys: async () => [],
  landPotPayouts: async () => ({ scanFrom: 1000n, claimed: [], landed: [] }),
}))

const sync = await import("../src/features/paylink/potSavingsSync")
const { AppNotificationStore } = await import("@obsidion/front-core")
const { webStorage } = await import("../src/platform/storage/WebStorageAdapter")
const { runUserFlow } = await import("../src/features/provingGate")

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
  h.balances.clear()
  h.broadcast.mockClear()
  h.find.mockReset()
  h.find.mockResolvedValue({ found: [], next: 0 })
  h.tags = []
  h.resolve.mockReset()
  h.ticketRows = []
  h.potPaid.mockClear()
  h.landPotPaid.mockReset()
  h.refreshBalance.mockClear()
  h.member = 1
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

  it("credits a chip-in from outside the roster to the creator's slot, only on a pot open to its link", async () => {
    h.member = -1
    await expect(sync.addToSavingPot(deps, "frag", SHARE)).rejects.toThrow("not a member")
    expect(h.moveToPot).not.toHaveBeenCalled()
    h.params = { ...h.params, potOpen: true }
    await sync.addToSavingPot(deps, "frag", 5n * SHARE)
    const [[target, amount]] = h.moveToPot.mock.calls as unknown as [
      [{ memberIndex: number; arrivalSalt: Fr; nonce: string }, bigint],
    ]
    expect(target.memberIndex).toBe(sync.CHIP_IN_SLOT)
    expect(target.nonce).toBe(potEscrowNonce(MSK, POT, sync.CHIP_IN_SLOT, 0))
    expect(amount).toBe(5n * SHARE)
  })

  it("refuses a pot made on another profile's tokens", async () => {
    h.params = { ...h.params, potToken: AztecAddress.fromStringUnsafe("0x" + "0c".repeat(32)) }
    await expect(sync.addToSavingPot(deps, "frag", SHARE)).rejects.toThrow(
      "Made with another version.",
    )
    expect(h.moveToPot).not.toHaveBeenCalled()
  })
})

describe("L1 deposit addresses of a pot that saves", () => {
  const counter = () => h.store.get(`webwallet.pot.escrowCounter.${POT.toString().toLowerCase()}.1`)

  it("broadcasts an address only once a tapped transaction has let go of the prover", async () => {
    let finish = () => {}
    const tapped = runUserFlow(() => new Promise<void>((r) => (finish = r)))
    const shown = await sync.potSkyDepositAddress(deps, "frag")
    await new Promise((r) => setTimeout(r, 20))
    expect(h.broadcast).not.toHaveBeenCalled()
    finish()
    await tapped
    await shown.published
    expect(h.broadcast).toHaveBeenCalledTimes(1)
  })

  it("shows one address until DAI reaches it, then makes the next", async () => {
    const first = await sync.potSkyDepositAddress(deps, "frag")
    await first.published
    expect(h.broadcast).toHaveBeenCalledTimes(1)
    const again = await sync.potSkyDepositAddress(deps, "frag")
    await again.published
    expect(again.address).toBe(first.address)
    expect(h.broadcast).toHaveBeenCalledTimes(1)

    h.balances.set(first.address.toLowerCase(), 20n * SHARE)
    const next = await sync.potSkyDepositAddress(deps, "frag")
    await next.published
    expect(next.address).not.toBe(first.address)
    expect(counter()).toBe("2")
    expect(h.broadcast).toHaveBeenCalledTimes(2)
  })

  it("moves on once the screen sees the first deposit, even after the run empties it", async () => {
    const shown = await sync.potSkyDepositAddress(deps, "frag")
    expect(await sync.potSkyAddressFunded(deps, "frag", shown.address)).toBe(false)
    h.balances.set(shown.address.toLowerCase(), 20n * SHARE)
    expect(await sync.potSkyAddressFunded(deps, "frag", shown.address)).toBe(true)
    h.balances.set(shown.address.toLowerCase(), 0n)
    expect((await sync.potSkyDepositAddress(deps, "frag")).address).not.toBe(shown.address)
  })

  it("shows no address while the sUSDS portal is frozen", async () => {
    h.frozen = true
    await expect(sync.potSkyDepositAddress(deps, "frag")).rejects.toThrow(
      "Deposits to this pot are paused.",
    )
    expect(h.broadcast).not.toHaveBeenCalled()
  })

  it("finds a restored wallet's addresses and moves its counter past them", async () => {
    let restored = ""
    h.find.mockImplementation(
      async (args: {
        escrowAt: (k: number, tip: bigint) => Promise<string>
        used: (escrow: string) => Promise<boolean>
      }) => {
        restored = await args.escrowAt(3, SHARE / 2n)
        return { found: [{ k: 3, relayerTip: SHARE / 2n, escrow: restored }], next: 4 }
      },
    )
    const shown = await sync.potSkyDepositAddress(deps, "frag")
    expect(h.find).toHaveBeenCalledOnce()
    expect(shown.address).not.toBe(restored)
    expect(counter()).toBe("5")
    // Restored once: the counter now says where this wallet is.
    await sync.potSkyDepositAddress(deps, "frag")
    expect(h.find).toHaveBeenCalledOnce()
  })

  it("broadcasts a funded address's run again from the background pass, at most every half hour", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    try {
      const shown = await sync.potSkyDepositAddress(deps, "frag")
      await shown.published
      h.balances.set(shown.address.toLowerCase(), 20n * SHARE)
      await sync.requestPotSavingsPass(deps, "frag", POT.toString())
      // Its first broadcast is fresh: the relayer is still on it.
      expect(h.broadcast).toHaveBeenCalledTimes(1)

      vi.setSystemTime(Date.now() + 31 * 60_000)
      await sync.requestPotSavingsPass(deps, "frag", POT.toString())
      expect(h.broadcast).toHaveBeenCalledTimes(2)
      await sync.requestPotSavingsPass(deps, "frag", POT.toString())
      expect(h.broadcast).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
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

describe("paying a member of a pot that saves", () => {
  const MAYA = AztecAddress.fromBigIntUnsafe(5n)
  const ME = deps.account.getAddress()
  const SECRET = Fr.random()
  const member = () =>
    ({
      ...h.params,
      secret: SECRET,
      members: [MAYA, ME],
      signerPubkeys: [],
    } as unknown as Parameters<typeof sync.buildPotPayment>[0])
  const registered = (l2Address: AztecAddress) => ({
    status: "resolved",
    account: "0x" + "a1".repeat(20),
    l2Address: l2Address.toString(),
  })

  it("pays a member with no fresh ticket by their tag, and the approvers' check accepts it", async () => {
    h.tags = ["maya", null]
    h.resolve.mockResolvedValue(registered(MAYA))
    const { out } = await sync.buildPotPayment(member(), POT, { slot: 0 }, 88n * SHARE)
    expect(out.build).toMatchObject({
      kind: "outsider",
      outsider: { recipient: MAYA.toString(), recipientTag: "maya" },
    })
    expect(h.resolve).toHaveBeenCalledWith("maya")
    expect(await sync.potOutProblem({} as never, member(), POT, out)).toBeNull()
    // The leg's tips are 10% over the quote's 0.1 + 0.1, so 0.02 more burns and Maya still gets 88.
    expect(out.amount).toBe(88n * SHARE + SHARE / 50n)
  })

  it("keeps the ticket path for a member with a fresh ticket", async () => {
    h.tags = ["maya", null]
    const ticket = await buildPotPayoutTicket({
      masterSecret: MSK,
      member: MAYA,
      recoveryAccount: EthAddress.fromString("0x" + "ac".repeat(20)),
      potAddress: POT,
      chainId: new Fr(31337n),
      version: new Fr(1n),
      slot: 0,
      k: 0,
      factory: ("0x" + "fa".repeat(20)) as `0x${string}`,
      l1Executor: EthAddress.fromString(SAVINGS.plainWithdrawalExecutor),
      dai: EthAddress.fromString("0x" + "da".repeat(20)),
      quote: {
        escrowTip: SHARE / 10n,
        releaseTip: SHARE / 10n,
        withdrawalCutShares: 0n,
        depositCut: 0n,
        sharePrice: SHARE,
      },
      now: BigInt(Math.floor(Date.now() / 1000)),
    })
    h.ticketRows = [{ memberIndex: 0, ticket: payoutTicketToWire(ticket) }]
    const { out } = await sync.buildPotPayment(member(), POT, { slot: 0 }, 88n * SHARE)
    expect(out.build).toMatchObject({ kind: "member", member: { memberIndex: 0 } })
    expect(h.resolve).not.toHaveBeenCalled()
    // Sized to the ticket's own tips.
    expect(out.amount).toBe(88n * SHARE + SHARE / 50n)
  })

  it("blocks a member whose name the Registry does not know", async () => {
    h.tags = ["maya", null]
    h.resolve.mockResolvedValue({ status: "notFound" })
    await expect(sync.buildPotPayment(member(), POT, { slot: 0 }, 88n * SHARE)).rejects.toThrow(
      "@maya can't be paid yet: their name isn't registered.",
    )
    // A name that now points at someone else is no better.
    h.resolve.mockResolvedValue(registered(AztecAddress.fromBigIntUnsafe(9n)))
    await expect(sync.buildPotPayment(member(), POT, { slot: 0 }, 88n * SHARE)).rejects.toThrow(
      "@maya can't be paid yet: their name isn't registered.",
    )
  })

  it("lands in the member's wallet once, from the pot-paid message the run sends", async () => {
    h.tags = [null, "joe"]
    h.resolve.mockResolvedValue(registered(ME))
    const { out } = await sync.buildPotPayment(member(), POT, { slot: 1 }, 88n * SHARE)
    await sync.sendPotPaid(out as PotOutLeg, member())
    expect(h.potPaid).toHaveBeenCalledOnce()
    const sent = (h.potPaid.mock.calls[0] as unknown as [Record<string, unknown>])[0]
    expect(sent).toMatchObject({ recipientXmtpAddress: "xmtp:joe", senderTag: "joe" })
    const content = {
      ...sent,
      kind: "pot-paid",
      requestId: "r1",
      amountAtomic: String(sent.amountAtomic),
    } as unknown as Parameters<typeof sync.recordPotPaid>[0]
    expect(await sync.recordPotPaid(content)).toBe(true)
    expect(await sync.recordPotPaid(content)).toBe(false)

    h.landPotPaid.mockResolvedValueOnce({
      claimed: ["9"],
      landed: [{ inboxIndex: 9n, amount: 88n * SHARE, txHash: "0xcd", blockNumber: 1012n }],
      scanFrom: 1020n,
    })
    await sync.claimPotPaid(deps)
    const claim = (h.landPotPaid.mock.calls[0] as unknown as [{ salt: Fr; recipient: unknown }])[0]
    expect(claim.recipient).toEqual(ME)
    expect(claim.salt.equals(Fr.fromString(sent.salt as string))).toBe(true)
    expect(h.refreshBalance).toHaveBeenCalledOnce()

    await sync.claimPotPaid(deps)
    expect(h.landPotPaid).toHaveBeenCalledOnce()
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
    // And the bell says so, once.
    const bell = AppNotificationStore.get(webStorage)
      .list()
      .filter((n) => n.sourceId === `payout:${content.portal}:7`)
    expect(bell.map((n) => [n.title, n.description])).toEqual([
      ["Payment received", "Pot paid you $5"],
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
