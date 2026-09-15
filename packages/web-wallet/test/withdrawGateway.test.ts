/**
 * What the web withdraw rail persists about a mined burn. The tip is the load-bearing part: the
 * portal pays it out of the burned amount, and the record is the only place the sheet can learn
 * what the recipient is left with, since nothing reads it back off chain.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { getAddress, parseUnits, type Address, type Hex } from "viem"
import { WITHDRAW_PROCESSOR_TIP } from "@obsidion/core/constants"
import {
  cancelOperation,
  currentOperation,
  decodeWithdrawMeta,
  nextOperationId,
  type ScannedWithdrawEvent,
} from "@obsidion/sdk"
import { deriveSwapEscrowRecoveryKey } from "@obsidion/front-core"

const L2_TX = `0x${"0a".repeat(32)}` as Hex
// What the stubbed portal reads back as FPC_FUNDING_CUT — every route records it.
const CUT = 250_000_000_000_000_000n
// The tip a swap commits to is whatever the confirm step's simulation said; the gateway takes it as given.
const RELAYER_TIP = 3n * 10n ** 18n
const SWAP_COMMIT = { relayerTip: RELAYER_TIP, amountOut: 96_000_000n, decimals: 6 }
const RECIPIENT = `0x${"dd".repeat(20)}` as Address
const SWAP_TUPLE = {
  swapEscrowFactory: `0x${"fa".repeat(20)}`,
  portal: `0x${"70".repeat(20)}`,
  token: `0x${"da".repeat(20)}`,
  // Leading byte below the BN254 modulus — AztecAddress rejects anything at or above the field.
  l2SipaBroadcaster: `0x${"1b".repeat(32)}`,
}

vi.mock("../src/config/env", async (importOriginal) => {
  const { custom } = await import("viem")
  return {
    ...(await importOriginal<typeof import("../src/config/env")>()),
    getConfig: () => ({ l1ChainId: 11155111 }),
    l1Transport: () =>
      custom({
        request: async () => {
          throw new Error("no L1 in tests")
        },
      }),
  }
})
// The portal alone resolves no withdrawal wiring, so the chain watcher is skipped, and it is what
// every route's FPC-cut read needs. Swap tests override the tuple per-test via mockTuple.
const PORTAL_ONLY = { portal: `0x${"70".repeat(20)}` }
const mockTuple = vi.fn<() => Record<string, string>>(() => ({ ...PORTAL_ONLY }))
// Only the seams that would dial the network are stubbed; `requireTupleField` stays REAL, so the
// thin-manifest tests below assert the message and the rejection rule production actually has.
// Every route reads the portal's FPC funding cut, so the client answers that one immutable.
vi.mock("../src/config/oxideTuple", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/oxideTuple")>()),
  getOxideTuple: async () => mockTuple(),
  l1PublicClient: () => ({ readContract: async () => CUT }),
}))
vi.mock("../src/features/onboarding/claimSponsorship", () => ({
  claimSponsorContext: async () => ({ fpcAddress: {}, policy: {} }),
  noteSubscribed: vi.fn(),
}))
vi.mock("../src/features/fees/fpcRefuel", () => ({ maybeRefuelFpc: vi.fn() }))
// The escrow's recovery signer derives from the passkey secret; an unlocked session answers it.
const MASTER_SECRET = { toString: () => `0x${"11".repeat(32)}` }
const mockSecretKey = vi.fn(async () => MASTER_SECRET as never)
vi.mock("../src/platform/auth/useAuthenticator", () => ({
  getAuthService: () => ({ getSecretKey: mockSecretKey }),
}))

// The swap leg's sdk seams: PXE registration is side-effectful against a real PXE, so it is
// stubbed; planSwapOnWithdraw / swapBroadcastCall stay real, which is what makes the
// escrow/calldata assertions below meaningful. The tier method returns a sentinel the gateway
// must hand to the burn UNTOUCHED — the broadcast rides the burn tx as a TEE-unsigned call.
const BROADCAST_INTERACTION = { kind: "broadcast-interaction" }
const broadcastTier = vi.fn(() => BROADCAST_INTERACTION)
// The rescan's event source reads PXE; the test hands it the events directly.
const scannedEvents = vi.fn<() => ScannedWithdrawEvent[]>(() => [])
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  ensureContractRegisteredInPXE: vi.fn(async () => {}),
  getSipaBroadcasterArtifact: vi.fn(async () => ({})),
  SIPABroadcasterContract: {
    at: vi.fn(() => ({ methods: { broadcast_l1_operation_2k: broadcastTier } })),
  },
  createWithdrawEventSource: vi.fn(() => ({
    headBlock: async () => 100,
    listWithdrawals: async () => scannedEvents(),
    blockTimestampMs: async () => 1_234_000,
  })),
}))

const { getWithdrawalStore, rescanWithdrawals, submitSponsoredWithdrawal } = await import(
  "../src/features/withdraw/withdrawGateway"
)

const deps = () =>
  ({
    wallet: { node: { getContract: async () => ({}) }, pxe: {} },
    account: { getAddress: () => ({ toString: () => "0xuser" }) },
    contractService: {},
    screener: { screen: async () => ({ compliant: true }) },
    tokenService: {
      fetchTokenInformation: async () => ({ symbol: "DAI" }),
      exitToL1PrivateSponsored: vi.fn(async () => ({
        txHash: L2_TX,
        blockNumber: 42,
        amount: parseUnits("120", 18),
        humanReadableAmount: "120",
        l1Recipient: RECIPIENT,
      })),
    },
  } as unknown as Parameters<typeof submitSponsoredWithdrawal>[0])

describe("submitSponsoredWithdrawal", () => {
  beforeEach(async () => {
    localStorage.clear()
    await getWithdrawalStore().clearAll()
    mockTuple.mockReturnValue({ ...PORTAL_ONLY })
  })

  it("records both halves of the fee beside the amount the burn removed", async () => {
    const record = await submitSponsoredWithdrawal(deps(), RECIPIENT, "120", vi.fn())

    expect(record.phase).toBe("l2_mined")
    expect(record.rawAmount).toBe(parseUnits("120", 18).toString())
    expect(record.processorTip).toBe(WITHDRAW_PROCESSOR_TIP.toString())
    expect(record.fpcFundingCut).toBe(CUT.toString())
    const stored = getWithdrawalStore().get(record.localId)
    expect(stored?.processorTip).toBe(WITHDRAW_PROCESSOR_TIP.toString())
    expect(stored?.fpcFundingCut).toBe(CUT.toString())
  })

  it("stamps the recipient alias onto the record", async () => {
    const record = await submitSponsoredWithdrawal(deps(), RECIPIENT, "120", vi.fn(), "Rainbow")
    expect(record.recipientAlias).toBe("Rainbow")
  })

  it("keeps the seeded tip on a pre-mine failure; the sheet hides the breakdown by phase", async () => {
    const failing = deps()
    failing.tokenService.exitToL1PrivateSponsored = (async () => {
      throw new Error("Passkey assertion returned no credential")
    }) as never

    await expect(submitSponsoredWithdrawal(failing, RECIPIENT, "120", vi.fn())).rejects.toThrow(
      /Passkey/,
    )

    const [record] = getWithdrawalStore().list()
    expect(record?.phase).toBe("failed")
    expect(record?.processorTip).toBe(WITHDRAW_PROCESSOR_TIP.toString())
  })

  it("keeps a mined burn at l2_mined when the watcher boot rejects after markMined", async () => {
    // The boot is memoized per module; a fresh import guarantees the withdrawal path is the one
    // that boots it. The first two tuple reads price the fee and stamp the deployment pre-record;
    // the third is the boot.
    vi.resetModules()
    const fresh = await import("../src/features/withdraw/withdrawGateway")
    mockTuple
      .mockReturnValueOnce({ ...PORTAL_ONLY })
      .mockReturnValueOnce({ ...PORTAL_ONLY })
      .mockImplementation(() => {
        throw new Error("manifest 503")
      })
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})

    try {
      const record = await fresh.submitSponsoredWithdrawal(deps(), RECIPIENT, "120", vi.fn())

      expect(record.phase).toBe("l2_mined")
      const stored = fresh.getWithdrawalStore().get(record.localId)
      expect(stored?.phase).toBe("l2_mined")
      expect(stored?.l2TxHash).toBe(L2_TX)
      expect(stored?.error).toBeUndefined()
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("watcher arm failed"),
        expect.any(Error),
      )
    } finally {
      warn.mockRestore()
    }
  })

  it("keeps a burn the node accepted open with its hash, for the tracker to settle", async () => {
    const failing = deps()
    failing.tokenService.exitToL1PrivateSponsored = (async () => {
      currentOperation()!.submittedTxHash = L2_TX
      throw new Error("receipt lookup failed")
    }) as never

    await expect(submitSponsoredWithdrawal(failing, RECIPIENT, "120", vi.fn())).rejects.toThrow(
      /receipt lookup/,
    )

    const [record] = getWithdrawalStore().list()
    expect(record).toMatchObject({ phase: "submitting", l2TxHash: L2_TX })
    expect(record?.error).toBeUndefined()
  })

  it("closes a passkey prompt without leaving a record behind", async () => {
    const failing = deps()
    failing.tokenService.exitToL1PrivateSponsored = (async () => {
      throw new DOMException("Prompt closed", "NotAllowedError")
    }) as never

    await expect(submitSponsoredWithdrawal(failing, RECIPIENT, "120", vi.fn())).rejects.toThrow(
      /Prompt closed/,
    )
    expect(getWithdrawalStore().list()).toHaveLength(0)
  })

  it("a cancel for the withdrawal's id before the runner opens leaves no record", async () => {
    const operationId = nextOperationId("withdraw")
    const d = deps()
    const cancelWhileBuilding = (stage: string) => {
      if (stage === "building") cancelOperation(operationId)
    }
    await expect(
      submitSponsoredWithdrawal(
        d,
        RECIPIENT,
        "120",
        cancelWhileBuilding,
        undefined,
        "DAI",
        undefined,
        operationId,
      ),
    ).rejects.toMatchObject({ name: "AbortError" })
    expect(getWithdrawalStore().list()).toHaveLength(0)
    expect(d.tokenService.exitToL1PrivateSponsored).not.toHaveBeenCalled()
  })

  it("burns under the id the screen gave", async () => {
    const operationId = nextOperationId("withdraw")
    const d = deps()
    const record = await submitSponsoredWithdrawal(
      d,
      RECIPIENT,
      "120",
      vi.fn(),
      undefined,
      "DAI",
      undefined,
      operationId,
    )
    expect(record.operationId).toBe(operationId)
    const exitOpts = (d.tokenService.exitToL1PrivateSponsored as ReturnType<typeof vi.fn>).mock
      .calls[0]![3] as { operationId?: string }
    expect(exitOpts.operationId).toBe(operationId)
  })

  it("sends no withdraw meta on the direct DAI path", async () => {
    const d = deps()
    await submitSponsoredWithdrawal(d, RECIPIENT, "120", vi.fn())
    const exitCall = (d.tokenService.exitToL1PrivateSponsored as ReturnType<typeof vi.fn>).mock
      .calls[0]!
    expect((exitCall[3] as { meta?: unknown }).meta).toBeUndefined()
  })

  it("leaves every swap field unset and rides no broadcast on the direct DAI path", async () => {
    const d = deps()
    const record = await submitSponsoredWithdrawal(d, RECIPIENT, "120", vi.fn())
    expect(record.swapOutput).toBeUndefined()
    expect(record.swapEscrow).toBeUndefined()
    expect(record.swapNonce).toBeUndefined()
    const exitOpts = (d.tokenService.exitToL1PrivateSponsored as ReturnType<typeof vi.fn>).mock
      .calls[0]![3] as { teeUnsignedInteractions?: unknown[] }
    expect(exitOpts.teeUnsignedInteractions).toBeUndefined()
  })
})

describe("submitSponsoredWithdrawal — swap-on-withdraw", () => {
  beforeEach(async () => {
    localStorage.clear()
    await getWithdrawalStore().clearAll()
    mockTuple.mockReturnValue(SWAP_TUPLE)
    broadcastTier.mockClear()
  })

  it("burns to the planned escrow with the broadcast riding the same tx", async () => {
    const d = deps()
    const record = await submitSponsoredWithdrawal(
      d,
      RECIPIENT,
      "120",
      vi.fn(),
      undefined,
      "USDC",
      SWAP_COMMIT,
    )

    // The burn recipient is the escrow, never the user's wallet — that stays on the record.
    const exitCall = (d.tokenService.exitToL1PrivateSponsored as ReturnType<typeof vi.fn>).mock
      .calls[0]!
    const burnRecipient = exitCall[0] as { toString(): string }
    expect(record.recipient).toBe(RECIPIENT)
    expect(record.swapEscrow?.toLowerCase()).toBe(burnRecipient.toString().toLowerCase())
    expect(record.swapEscrow?.toLowerCase()).not.toBe(RECIPIENT.toLowerCase())

    expect(record.swapOutput).toBe("USDC")
    expect(record.swapNonce).toMatch(/^0x[0-9a-f]{64}$/i)
    expect(record.swapRelayerTip).toBe(RELAYER_TIP.toString())
    expect(record.phase).toBe("l2_mined")

    // The escrow commits to a recovery signer only this wallet can re-derive, and to the factory
    // its address came from — both stored, so a later recovery targets the same escrow.
    expect(record.swapRecoveryAddress).toBe(
      deriveSwapEscrowRecoveryKey(MASTER_SECRET, record.swapNonce!).address,
    )
    expect(record.swapEscrowFactory).toBe(SWAP_TUPLE.swapEscrowFactory)

    // ONE sponsored tx: the escrow deploy fits the smallest broadcast tier and the interaction is
    // handed to the burn as a TEE-unsigned batch member — a mined burn implies a mined broadcast.
    expect(broadcastTier).toHaveBeenCalledTimes(1)
    expect(
      (exitCall[3] as { teeUnsignedInteractions?: unknown[] }).teeUnsignedInteractions,
    ).toEqual([BROADCAST_INTERACTION])

    // The burn's Withdraw event carries the escrow args, so a rescan rebuilds this record.
    expect(decodeWithdrawMeta((exitCall[3] as { meta?: bigint[] }).meta)).toEqual({
      swap: {
        output: "USDC",
        recipient: getAddress(RECIPIENT),
        factory: getAddress(SWAP_TUPLE.swapEscrowFactory),
        recoveryAddress: record.swapRecoveryAddress,
        relayerTip: RELAYER_TIP,
        nonce: record.swapNonce,
      },
    })
  })

  it("rebuilds the records a rescan finds and skips the burns already stored", async () => {
    localStorage.setItem(
      "webwallet.identity",
      JSON.stringify({ address: `0x${"1a".repeat(32)}`, claimedAt: 0 }),
    )
    const d = deps()
    const known = await submitSponsoredWithdrawal(
      d,
      RECIPIENT,
      "120",
      vi.fn(),
      undefined,
      "USDC",
      SWAP_COMMIT,
    )
    scannedEvents.mockReturnValue([
      {
        txHash: known.l2TxHash!,
        blockNumber: 42,
        l1Recipient: known.swapEscrow!,
        amount: parseUnits("120", 18),
      },
      {
        txHash: `0x${"0b".repeat(32)}`,
        blockNumber: 50,
        l1Recipient: known.swapEscrow!,
        amount: parseUnits("60", 18),
        swap: {
          output: "USDC",
          recipient: RECIPIENT,
          factory: getAddress(SWAP_TUPLE.swapEscrowFactory),
          recoveryAddress: known.swapRecoveryAddress!,
          relayerTip: RELAYER_TIP,
          nonce: known.swapNonce!,
        },
      },
    ])

    const rebuilt = await rescanWithdrawals(d.wallet, d.tokenService)

    expect(rebuilt).toHaveLength(1)
    expect(rebuilt[0]).toMatchObject({
      l2TxHash: `0x${"0b".repeat(32)}`,
      phase: "l2_mined",
      amount: "60",
      recipient: RECIPIENT,
      swapEscrow: known.swapEscrow,
      swapNonce: known.swapNonce,
      swapRecoveryAddress: known.swapRecoveryAddress,
      startTime: 1_234_000,
      rebuilt: true,
    })
    expect(getWithdrawalStore().list()).toHaveLength(2)
    // Memoized per page load: a second call is the same pass.
    expect(await rescanWithdrawals(d.wallet, d.tokenService)).toBe(rebuilt)
  })

  it("persists the FPC cut and the confirm-time simulation for the detail sheet", async () => {
    const record = await submitSponsoredWithdrawal(
      deps(),
      RECIPIENT,
      "120",
      vi.fn(),
      undefined,
      "ETH",
      { relayerTip: RELAYER_TIP, amountOut: parseUnits("0.5", 18), decimals: 18 },
    )

    const stored = getWithdrawalStore().get(record.localId)
    expect(stored?.fpcFundingCut).toBe(CUT.toString()) // the stubbed portal read
    expect(stored?.swapRelayerTip).toBe(RELAYER_TIP.toString())
    expect(stored?.swapEstimatedOut).toBe(parseUnits("0.5", 18).toString())
    expect(stored?.swapOutputDecimals).toBe(18)
  })

  it("refuses a swap without a simulated tip, before any record exists", async () => {
    await expect(
      submitSponsoredWithdrawal(deps(), RECIPIENT, "120", vi.fn(), undefined, "USDC"),
    ).rejects.toThrow(/Swap fee unavailable/)
    expect(getWithdrawalStore().list()).toHaveLength(0)
  })

  it("fails before any record exists when the manifest names no factory", async () => {
    mockTuple.mockReturnValue({})
    await expect(
      submitSponsoredWithdrawal(deps(), RECIPIENT, "120", vi.fn(), undefined, "ETH", SWAP_COMMIT),
    ).rejects.toThrow(/swapEscrowFactory/)
    expect(getWithdrawalStore().list()).toHaveLength(0)
  })

  it("fails before any record exists while the wallet is locked — no signer, no escrow", async () => {
    mockSecretKey.mockResolvedValueOnce(undefined as never)
    await expect(
      submitSponsoredWithdrawal(deps(), RECIPIENT, "120", vi.fn(), undefined, "USDC", SWAP_COMMIT),
    ).rejects.toThrow(/Unlock your wallet/)
    expect(getWithdrawalStore().list()).toHaveLength(0)
  })

  it("fails before any record exists when the manifest names no broadcaster", async () => {
    mockTuple.mockReturnValue({ ...SWAP_TUPLE, l2SipaBroadcaster: "" })
    await expect(
      submitSponsoredWithdrawal(deps(), RECIPIENT, "120", vi.fn(), undefined, "USDT", SWAP_COMMIT),
    ).rejects.toThrow(/l2SipaBroadcaster/)
    expect(getWithdrawalStore().list()).toHaveLength(0)
  })
})

describe("submitSponsoredWithdrawal — a burn that may have been sent", () => {
  // Enough for the watcher to boot: withdrawal wiring plus the DAI the swap reader needs.
  const WIRED_TUPLE = {
    portal: `0x${"70".repeat(20)}`,
    pool: `0x${"71".repeat(20)}`,
    l2Token: `0x${"1c".repeat(32)}`,
    rollupVersion: "1",
    token: `0x${"da".repeat(20)}`,
  }

  // The watcher boot is memoized per module, so each case boots a fresh copy.
  async function fresh() {
    vi.resetModules()
    const gateway = await import("../src/features/withdraw/withdrawGateway")
    const sdk = await import("@obsidion/sdk")
    const frontCore = await import("@obsidion/front-core")
    localStorage.clear()
    await gateway.getWithdrawalStore().clearAll()
    const sentThenFailed = deps()
    sentThenFailed.tokenService.exitToL1PrivateSponsored = (async () => {
      sdk.currentOperation()!.submittedTxHash = L2_TX
      throw new Error("receipt lookup failed")
    }) as never
    const submit = () =>
      gateway.submitSponsoredWithdrawal(
        sentThenFailed,
        RECIPIENT,
        "120",
        vi.fn(),
        undefined,
        "DAI",
        undefined,
        sdk.nextOperationId("withdraw"),
      )
    return { gateway, frontCore, submit }
  }

  it("arms the watcher on the record the runner kept open, then rethrows", async () => {
    const { gateway, frontCore, submit } = await fresh()
    mockTuple.mockReturnValue(WIRED_TUPLE)
    const tracker = { resumeAll: vi.fn(async () => {}), watch: vi.fn(async () => {}) }
    vi.spyOn(frontCore.WithdrawalTrackingService, "get").mockReturnValue(tracker as never)

    await expect(submit()).rejects.toMatchObject({ name: "SubmittedTxError", txHash: L2_TX })

    const [kept] = gateway.getWithdrawalStore().list()
    expect(kept).toMatchObject({ phase: "submitting", l2TxHash: L2_TX, dispatchUnconfirmed: true })
    expect(tracker.watch).toHaveBeenCalledWith(expect.objectContaining({ localId: kept!.localId }))
  })

  it("a watcher that fails to boot does not change the error", async () => {
    const { gateway, submit } = await fresh()
    // The first two reads price the fee cut and stamp the deployment; the third is the watcher
    // boot, and only that one may throw — the point of the test is that its failure is swallowed.
    mockTuple
      .mockReturnValueOnce({ ...PORTAL_ONLY })
      .mockReturnValueOnce({ ...PORTAL_ONLY })
      .mockImplementation(() => {
        throw new Error("manifest 503")
      })
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    try {
      await expect(submit()).rejects.toMatchObject({ name: "SubmittedTxError", txHash: L2_TX })
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("watcher arm failed"),
        expect.any(Error),
      )
      expect(gateway.getWithdrawalStore().list()[0]).toMatchObject({
        phase: "submitting",
        l2TxHash: L2_TX,
      })
    } finally {
      warn.mockRestore()
    }
  })
})
