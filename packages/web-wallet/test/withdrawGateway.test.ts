/**
 * What the web withdraw rail persists about a mined burn. The tip is the load-bearing part: the
 * portal pays it out of the burned amount, and the record is the only place the sheet can learn
 * what the recipient is left with, since nothing reads it back off chain.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { parseUnits, type Address, type Hex } from "viem"
import { WITHDRAW_PROCESSOR_TIP } from "@obsidion/core/constants"

const L2_TX = `0x${"0a".repeat(32)}` as Hex
const BROADCAST_TX = `0x${"0b".repeat(32)}` as Hex
const RECIPIENT = `0x${"dd".repeat(20)}` as Address
const SWAP_TUPLE = {
  swapEscrowFactory: `0x${"fa".repeat(20)}`,
  token: `0x${"da".repeat(20)}`,
  // Leading byte below the BN254 modulus — AztecAddress rejects anything at or above the field.
  l2SipaBroadcaster: `0x${"1b".repeat(32)}`,
}

vi.mock("../src/config/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/env")>()),
  getConfig: () => ({ l1ChainId: 11155111 }),
  l1Transport: () => ({}),
}))
// An empty tuple resolves no withdrawal wiring, so the chain watcher is skipped. Swap tests
// override the tuple per-test via mockTuple.
const mockTuple = vi.fn<() => Record<string, string>>(() => ({}))
vi.mock("../src/config/oxideTuple", () => ({
  getOxideTuple: async () => mockTuple(),
  requireTupleField: (tuple: Record<string, string>, field: string) => {
    const value = tuple[field]
    if (!value) throw new Error(`oxide manifest is missing ${field}`)
    return value
  },
}))
vi.mock("../src/features/onboarding/accountSetup", () => ({
  claimSponsorContext: async () => ({ fpcAddress: {}, policy: {} }),
  noteSubscribed: vi.fn(),
}))
vi.mock("../src/features/fees/fpcRefuel", () => ({ maybeRefuelFpc: vi.fn() }))

// The swap broadcast leg's sdk seams: registration and the ClaimFPC payload builders are
// side-effectful against a real PXE, so they are stubbed; planSwapOnWithdraw / swapBroadcastCall
// stay real, which is what makes the escrow/calldata assertions below meaningful.
const broadcastTier = vi.fn(() => ({
  request: async () => ({ calls: [{ name: "broadcast_l1_operation_16k" }] }),
}))
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  ensureContractRegisteredInPXE: vi.fn(async () => {}),
  getSipaBroadcasterArtifact: vi.fn(async () => ({})),
  SIPABroadcasterContract: {
    at: vi.fn(() => ({ methods: { broadcast_l1_operation_16k: broadcastTier } })),
  },
  buildClaimSponsorPayload: vi.fn(async () => ({ sponsored: true })),
  claimFpcSponsoredFee: vi.fn(() => ({ fee: true })),
}))

const { getWithdrawalStore, submitSponsoredWithdrawal } = await import(
  "../src/features/withdraw/withdrawGateway"
)

const deps = () =>
  ({
    wallet: {
      node: { getContract: async () => ({}) },
      pxe: {},
      sendTx: vi.fn(async () => ({ receipt: { txHash: BROADCAST_TX } })),
    },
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
    mockTuple.mockReturnValue({})
  })

  it("records the flat processor tip beside the amount the burn removed", async () => {
    const record = await submitSponsoredWithdrawal(deps(), RECIPIENT, "120", vi.fn())

    expect(record.phase).toBe("l2_mined")
    expect(record.rawAmount).toBe(parseUnits("120", 18).toString())
    expect(record.processorTip).toBe(WITHDRAW_PROCESSOR_TIP.toString())
    expect(getWithdrawalStore().get(record.localId)?.processorTip).toBe(
      WITHDRAW_PROCESSOR_TIP.toString(),
    )
  })

  it("stamps the recipient alias onto the record", async () => {
    const record = await submitSponsoredWithdrawal(deps(), RECIPIENT, "120", vi.fn(), "Rainbow")
    expect(record.recipientAlias).toBe("Rainbow")
  })

  it("leaves a pre-mine failure without a tip, so it shows no breakdown", async () => {
    const failing = deps()
    failing.tokenService.exitToL1PrivateSponsored = (async () => {
      throw new Error("Passkey assertion returned no credential")
    }) as never

    await expect(submitSponsoredWithdrawal(failing, RECIPIENT, "120", vi.fn())).rejects.toThrow(
      /Passkey/,
    )

    const [record] = getWithdrawalStore().list()
    expect(record?.phase).toBe("failed")
    expect(record?.processorTip).toBeUndefined()
  })

  it("drops the seeded record when the stage callback cancels before the burn", async () => {
    const cancel = (stage: string) => {
      if (stage === "proving") throw new Error("Cancelled")
    }
    await expect(submitSponsoredWithdrawal(deps(), RECIPIENT, "120", cancel)).rejects.toThrow(
      /Cancelled/,
    )
    expect(getWithdrawalStore().list()).toHaveLength(0)
  })

  it("leaves every swap field unset on the direct DAI path", async () => {
    const record = await submitSponsoredWithdrawal(deps(), RECIPIENT, "120", vi.fn())
    expect(record.swapOutput).toBeUndefined()
    expect(record.swapEscrow).toBeUndefined()
    expect(record.swapNonce).toBeUndefined()
  })
})

describe("submitSponsoredWithdrawal — swap-on-withdraw", () => {
  beforeEach(async () => {
    localStorage.clear()
    await getWithdrawalStore().clearAll()
    mockTuple.mockReturnValue(SWAP_TUPLE)
    broadcastTier.mockClear()
  })

  it("burns to the planned escrow and persists the recovery fields before the burn", async () => {
    const d = deps()
    const record = await submitSponsoredWithdrawal(d, RECIPIENT, "120", vi.fn(), undefined, "USDC")

    // The burn recipient is the escrow, never the user's wallet — that stays on the record.
    const burnRecipient = (d.tokenService.exitToL1PrivateSponsored as ReturnType<typeof vi.fn>).mock
      .calls[0]![0] as { toString(): string }
    expect(record.recipient).toBe(RECIPIENT)
    expect(record.swapEscrow?.toLowerCase()).toBe(burnRecipient.toString().toLowerCase())
    expect(record.swapEscrow?.toLowerCase()).not.toBe(RECIPIENT.toLowerCase())

    expect(record.swapOutput).toBe("USDC")
    expect(record.swapNonce).toMatch(/^0x[0-9a-f]{64}$/i)
    expect(record.swapRelayerTip).toBe("0")
    expect(record.swapBroadcastTxHash).toBe(BROADCAST_TX)
    expect(record.phase).toBe("l2_mined")

    // The broadcast rode the sponsored rail: the escrow deploy fits the smallest broadcast tier.
    expect(broadcastTier).toHaveBeenCalledTimes(1)
    expect((d.wallet as { sendTx: ReturnType<typeof vi.fn> }).sendTx).toHaveBeenCalledTimes(1)
  })

  it("keeps the mined record when the broadcast tx fails", async () => {
    const d = deps()
    ;(d.wallet as { sendTx: ReturnType<typeof vi.fn> }).sendTx = vi.fn(async () => {
      throw new Error("broadcast prove failed")
    })
    const record = await submitSponsoredWithdrawal(d, RECIPIENT, "120", vi.fn(), undefined, "USDT")

    expect(record.phase).toBe("l2_mined")
    expect(record.swapBroadcastTxHash).toBeUndefined()
    // The recovery handle survives: escrow args are rebuildable from the record alone.
    expect(record.swapEscrow).toBeDefined()
    expect(record.swapNonce).toBeDefined()
  })

  it("fails before any record exists when the manifest names no factory", async () => {
    mockTuple.mockReturnValue({})
    await expect(
      submitSponsoredWithdrawal(deps(), RECIPIENT, "120", vi.fn(), undefined, "ETH"),
    ).rejects.toThrow(/swapEscrowFactory/)
    expect(getWithdrawalStore().list()).toHaveLength(0)
  })
})
