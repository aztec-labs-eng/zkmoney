/**
 * What the paylink L1 claim hands to the burn and persists. The swap route mirrors a balance
 * withdrawal: the burn pays the planned escrow, its deploy broadcast rides the same tx, and the
 * record carries the escrow args plus the confirm-time quote the detail sheet renders.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { parseUnits, type Address, type Hex } from "viem"
import { DEFAULT_CONTRACTS, WITHDRAW_PROCESSOR_TIP } from "@obsidion/core/constants"

const RELAYER_TIP = 5n * 10n ** 18n
const SWAP_COMMIT = { relayerTip: RELAYER_TIP, amountOut: 1n, decimals: 18 }
const L2_TX = `0x${"0a".repeat(32)}` as Hex
const RECIPIENT = `0x${"dd".repeat(20)}` as Address
const SWAP_TUPLE = {
  swapEscrowFactory: `0x${"fa".repeat(20)}`,
  portal: `0x${"70".repeat(20)}`,
  token: `0x${"da".repeat(20)}`,
  // Leading byte below the BN254 modulus — AztecAddress rejects anything at or above the field.
  l2SipaBroadcaster: `0x${"1b".repeat(32)}`,
}

const link = () => ({
  paylinkType: DEFAULT_CONTRACTS.paylinkDirect,
  secret: { toString: () => "0xsecret", toBuffer: () => new Uint8Array(32) },
  classId: { toString: () => "0x1234" },
  chainId: 31337,
  rollupVersion: 1,
})
const linkParams = link()
// The escrow note the burn spends; the link itself carries no amount.
let escrowAmount = parseUnits("120", 18)

vi.mock("../src/config/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/env")>()),
  getConfig: () => ({ l1ChainId: 11155111, network: "sandbox" }),
  l1Transport: () => ({}),
}))
// An empty tuple resolves no withdrawal wiring, so the chain watcher is skipped; swap tests
// override it. The plan reads the portal's FPC funding cut, so the client answers that immutable.
const mockTuple = vi.fn<() => Record<string, string>>(() => ({}))
vi.mock("../src/config/oxideTuple", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/oxideTuple")>()),
  getOxideTuple: async () => mockTuple(),
  l1PublicClient: () => ({ readContract: async () => 0n }),
}))
vi.mock("../src/features/onboarding/claimSponsorship", () => ({
  claimSponsorContext: async () => ({ fpcAddress: {}, policy: {} }),
  noteSubscribed: vi.fn(),
}))
vi.mock("../src/features/fees/fpcRefuel", () => ({ maybeRefuelFpc: vi.fn() }))
vi.mock("../src/features/migration/historicTokenContext", () => ({
  findHistoricTuple: vi.fn(),
  historicSponsorTargets: vi.fn(),
  historicTokenContext: vi.fn(),
}))
vi.mock("../src/platform/auth/useAuthenticator", () => ({
  getAuthService: () => ({
    getSecretKey: async () => ({ toString: () => `0x${"07".repeat(32)}` }),
  }),
}))
vi.mock("../src/lib/analytics", () => ({
  firePaylinkEvent: vi.fn(),
  paylinkPh: async () => "ph",
  amountBucket: () => "under_50",
}))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  upsertSavedL1WalletContact: vi.fn(),
  patchClaimRowMemo: vi.fn(),
  readPaylinkNote: async () => ({ amount: escrowAmount }),
}))

// The burn is the sdk's; here it only reports a mined tx. The broadcast tier returns a sentinel the
// flow must hand to the burn UNTOUCHED, and planSwapOnWithdraw / swapBroadcastCall stay real.
const BROADCAST_INTERACTION = { kind: "broadcast-interaction" }
const broadcastTier = vi.fn(() => BROADCAST_INTERACTION)
const claimToL1 = vi.fn(async () => ({ txHash: L2_TX, blockNumber: 42 }))
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  PaylinkService: class {
    claimSponsoredPaylinkToL1 = claimToL1
  },
  decodePaylinkInline: () => linkParams,
  ensureContractRegisteredInPXE: vi.fn(async () => {}),
  getSipaBroadcasterArtifact: vi.fn(async () => ({})),
  SIPABroadcasterContract: {
    at: vi.fn(() => ({ methods: { broadcast_l1_operation_2k: broadcastTier } })),
  },
}))

const { claimLinkToL1 } = await import("../src/features/paylink/sponsoredPaylink")
const { getWithdrawalStore } = await import("../src/features/withdraw/withdrawGateway")

const deps = () =>
  ({
    wallet: { node: { getContract: async () => ({}) }, pxe: {} },
    account: { getAddress: () => ({ toString: () => "0xuser" }) },
    contractService: {},
    tokenService: { fetchTokenInformation: async () => ({ symbol: "DAI" }) },
    teeSigner: {},
    rollupAddress: {},
  } as unknown as Parameters<typeof claimLinkToL1>[0])
const screener = { screen: async () => ({ compliant: true }) } as never

const burnArgs = () => {
  const [, recipient, opts] = claimToL1.mock.calls[0]! as unknown as [
    unknown,
    { toString(): string },
    { teeUnsignedInteractions?: unknown[] },
  ]
  return { recipient: recipient.toString().toLowerCase(), opts }
}

describe("claimLinkToL1", () => {
  beforeEach(async () => {
    localStorage.clear()
    await getWithdrawalStore().clearAll()
    mockTuple.mockReturnValue({})
    escrowAmount = parseUnits("120", 18)
    claimToL1.mockClear()
    broadcastTier.mockClear()
  })

  it("burns straight to the recipient with no swap fields on the direct route", async () => {
    const record = await claimLinkToL1(deps(), "frag-direct", RECIPIENT, screener, vi.fn())

    expect(record.source).toBe("paylink")
    expect(record.phase).toBe("l2_mined")
    expect(record.swapOutput).toBeUndefined()
    expect(record.swapEscrow).toBeUndefined()
    const { recipient, opts } = burnArgs()
    expect(recipient).toBe(RECIPIENT.toLowerCase())
    expect(opts.teeUnsignedInteractions).toBeUndefined()
  })

  it("burns to the planned escrow with the broadcast riding the same tx on a swap", async () => {
    mockTuple.mockReturnValue(SWAP_TUPLE)
    const record = await claimLinkToL1(
      deps(),
      "frag-swap",
      RECIPIENT,
      screener,
      vi.fn(),
      "Rainbow",
      "USDC",
      { relayerTip: RELAYER_TIP, amountOut: parseUnits("119", 6), decimals: 6 },
    )

    // The burn recipient is the escrow, never the user's wallet — that stays on the record.
    const { recipient, opts } = burnArgs()
    expect(record.recipient).toBe(RECIPIENT)
    expect(record.recipientAlias).toBe("Rainbow")
    expect(record.swapEscrow?.toLowerCase()).toBe(recipient)
    expect(recipient).not.toBe(RECIPIENT.toLowerCase())
    expect(broadcastTier).toHaveBeenCalledTimes(1)
    expect(opts.teeUnsignedInteractions).toEqual([BROADCAST_INTERACTION])

    const stored = getWithdrawalStore().get(record.localId)
    expect(stored?.swapOutput).toBe("USDC")
    expect(stored?.swapNonce).toMatch(/^0x[0-9a-f]{64}$/i)
    expect(stored?.swapRelayerTip).toBe(RELAYER_TIP.toString())
    expect(stored?.swapFpcFundingCut).toBe("0") // the stubbed portal read
    expect(stored?.swapEstimatedOut).toBe(parseUnits("119", 6).toString())
    expect(stored?.swapOutputDecimals).toBe(6)
    expect(stored?.phase).toBe("l2_mined")
  })

  it("burns to a pre-planned leg's escrow without planning again", async () => {
    const escrow = `0x${"ee".repeat(20)}` as Address
    const leg = {
      output: "USDC",
      plan: {
        escrow,
        escrowArgs: {
          nonce: `0x${"07".repeat(32)}`,
          recoveryAddress: RECIPIENT,
          relayerTip: RELAYER_TIP,
        },
      },
      broadcast: BROADCAST_INTERACTION,
      factory: SWAP_TUPLE.swapEscrowFactory,
      fpcFundingCut: 0n,
      meta: [],
    } as never
    // No factory in the tuple: planning here would throw, so the leg must be taken as given.
    const record = await claimLinkToL1(
      deps(),
      "frag-planned",
      RECIPIENT,
      screener,
      vi.fn(),
      undefined,
      "USDC",
      SWAP_COMMIT,
      undefined,
      leg,
    )
    const { recipient, opts } = burnArgs()
    expect(recipient).toBe(escrow)
    expect(opts.teeUnsignedInteractions).toEqual([BROADCAST_INTERACTION])
    expect(broadcastTier).not.toHaveBeenCalled()
    expect(record.swapEscrow).toBe(escrow)
    expect(record.swapOutput).toBe("USDC")
  })

  it("refuses a link that leaves the escrow nothing to swap, before any record exists", async () => {
    mockTuple.mockReturnValue(SWAP_TUPLE)
    // The stubbed portal cut is 0, so the floor is the two tips.
    escrowAmount = WITHDRAW_PROCESSOR_TIP + RELAYER_TIP
    await expect(
      claimLinkToL1(
        deps(),
        "frag-floor",
        RECIPIENT,
        screener,
        vi.fn(),
        undefined,
        "ETH",
        SWAP_COMMIT,
      ),
    ).rejects.toThrow(/nothing left to swap/)
    expect(getWithdrawalStore().list()).toHaveLength(0)
    expect(claimToL1).not.toHaveBeenCalled()
  })

  it("fails before any record exists when the manifest names no factory", async () => {
    await expect(
      claimLinkToL1(
        deps(),
        "frag-nofactory",
        RECIPIENT,
        screener,
        vi.fn(),
        undefined,
        "ETH",
        SWAP_COMMIT,
      ),
    ).rejects.toThrow(/swapEscrowFactory/)
    expect(getWithdrawalStore().list()).toHaveLength(0)
  })
})
