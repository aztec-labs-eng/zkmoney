/**
 * The two-leg fresh-address withdrawal: the gas leg first, the funds leg only once the gas burn is
 * mined, one group id on both records and in both burns' options, and each leg's burn carrying its
 * route floor on top of what the recipient should receive.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { formatUnits, getAddress, parseUnits, type Address, type Hex } from "viem"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import { newWithdrawalLocalId, type WithdrawalRecord } from "@obsidion/front-core"
import { ProvingStage, provingProgress } from "@obsidion/proving-progress"

const GAS_TX = `0x${"0a".repeat(32)}` as Hex
const FUNDS_TX = `0x${"0b".repeat(32)}` as Hex
// What the stubbed portal reads back as FPC_FUNDING_CUT.
const CUT = 250_000_000_000_000_000n
const RECIPIENT = getAddress(`0x${"dd".repeat(20)}`) as Address
const ACCOUNT = getAddress(`0x${"ac".repeat(20)}`)
const SWAP_TUPLE = {
  swapEscrowFactory: `0x${"fa".repeat(20)}`,
  accountFactory: `0x${"af".repeat(20)}`,
  portal: `0x${"70".repeat(20)}`,
  token: `0x${"da".repeat(20)}`,
  l2Broadcaster: `0x${"1b".repeat(32)}`,
}
const PORTAL_STATE = { fpcFundingCut: CUT, frozen: false }

// Two routes, two floors: the ETH route's is the steeper one.
const GAS_QUOTE = {
  relayerTip: 2n * 10n ** 18n,
  amountOut: parseUnits("0.002", 18),
  decimals: 18,
  floorAtomic: parseUnits("3.25", 18),
}
const FUNDS_QUOTE = {
  relayerTip: 1n * 10n ** 18n,
  amountOut: 118_000_000n,
  decimals: 6,
  floorAtomic: parseUnits("2.5", 18),
}
const INPUT = {
  recipient: RECIPIENT,
  recipientAlias: "Fresh",
  fundsDisplay: "120",
  gasDisplay: "5",
  fundsAsset: "USDC" as const,
  quotes: { funds: FUNDS_QUOTE, gas: GAS_QUOTE },
}
const GAS_BURN = parseUnits("5", 18) + GAS_QUOTE.floorAtomic
const FUNDS_BURN = parseUnits("120", 18) + FUNDS_QUOTE.floorAtomic

vi.mock("../src/config/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/env")>()),
  getConfig: () => ({ l1ChainId: 11155111 }),
  l1Transport: () => ({}),
}))
const mockTuple = vi.fn<() => Record<string, string>>(() => ({ ...SWAP_TUPLE }))
const readContract = vi.fn(async ({ functionName }: { functionName: string }) =>
  functionName === "$frozen" ? false : functionName === "predictAccountAddress" ? ACCOUNT : CUT,
)
vi.mock("../src/config/oxideTuple", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/oxideTuple")>()),
  getOxideTuple: async () => mockTuple(),
  l1PublicClient: () => ({ readContract }),
}))
const claimSponsorContext = vi.fn(async () => ({ fpcAddress: {}, policy: {} }))
vi.mock("../src/features/onboarding/claimSponsorship", () => ({
  claimSponsorContext: (...args: unknown[]) => claimSponsorContext(...(args as [])),
  noteSubscribed: vi.fn(),
}))
vi.mock("../src/features/fees/fpcRefuel", () => ({ maybeRefuelFpc: vi.fn() }))
const MASTER_SECRET = { toString: () => `0x${"11".repeat(32)}` }
const mockSecretKey = vi.fn(async () => MASTER_SECRET as never)
vi.mock("../src/platform/auth/useAuthenticator", () => ({
  getAuthService: () => ({ getSecretKey: mockSecretKey }),
}))
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  createWithdrawEventSource: vi.fn(() => ({
    headBlock: async () => 100,
    listWithdrawals: async () => [],
    blockTimestampMs: async () => 1_234_000,
  })),
}))

const {
  freshLegBurnAmount,
  newWithdrawalGroupId,
  resumeFreshAddressFunds,
  submitFreshAddressWithdrawal,
} = await import("../src/features/withdraw/freshAddressGateway")
const { getWithdrawalStore } = await import("../src/features/withdraw/withdrawGateway")
const { getOperationStore } = await import("../src/features/operations/operations")

type ExitCall = [
  { toString(): string },
  string,
  unknown,
  { operationId: string; useRawAmount?: boolean; withdrawal: { group?: unknown } },
]

/** A burn that mines what it was asked to burn, with its own hash per leg. */
const exitMock = () =>
  vi.fn(async (_to: unknown, amount: string, _sponsor: unknown, opts: { withdrawal: unknown }) => {
    const leg = (opts.withdrawal as { group: { leg: string } }).group.leg
    return {
      txHash: leg === "gas" ? GAS_TX : FUNDS_TX,
      blockNumber: leg === "gas" ? 42 : 43,
      amount: BigInt(amount),
      humanReadableAmount: formatUnits(BigInt(amount), 18),
      l1Recipient: RECIPIENT,
    }
  })

const deps = () =>
  ({
    wallet: { node: { getContract: async () => ({}) }, pxe: {} },
    account: { getAddress: () => ({ toString: () => "0xuser" }) },
    contractService: {},
    screener: { screen: vi.fn(async () => ({ compliant: true })) },
    tokenService: {
      fetchTokenInformation: vi.fn(async () => ({ symbol: "DAI" })),
      exitToL1PrivateSponsored: exitMock(),
    },
  } as unknown as Parameters<typeof submitFreshAddressWithdrawal>[0])

const exitCalls = (d: ReturnType<typeof deps>) =>
  (d.tokenService.exitToL1PrivateSponsored as ReturnType<typeof vi.fn>).mock.calls as ExitCall[]

const seed = (fields: Partial<WithdrawalRecord> & Pick<WithdrawalRecord, "groupId" | "groupLeg">) =>
  getWithdrawalStore().create({
    localId: newWithdrawalLocalId(),
    recipient: RECIPIENT,
    recipientProvenance: "saved-recipient",
    amount: "8",
    tokenSymbol: "DAI",
    phase: "l2_mined",
    startTime: 1,
    ...fields,
  })

beforeEach(async () => {
  localStorage.clear()
  await getWithdrawalStore().clearAll()
  mockTuple.mockReturnValue({ ...SWAP_TUPLE })
  claimSponsorContext.mockClear()
})

describe("submitFreshAddressWithdrawal", () => {
  it("lands the funds leg as the picked asset", async () => {
    const result = await submitFreshAddressWithdrawal(
      deps(),
      { ...INPUT, fundsAsset: "USDT" },
      vi.fn(),
    )
    expect(result.gas?.swapOutput).toBe("ETH")
    expect(result.funds?.swapOutput).toBe("USDT")
    expect(result.funds?.swapEscrow?.toLowerCase()).not.toBe(result.gas?.swapEscrow?.toLowerCase())
  })

  it("burns the gas leg first, then the funds leg, both under one group", async () => {
    const d = deps()
    const result = await submitFreshAddressWithdrawal(d, INPUT, vi.fn())

    expect(result.groupId).toMatch(/^0x[0-9a-f]{32}$/)
    expect(result.gas).toMatchObject({
      groupId: result.groupId,
      groupLeg: "gas",
      swapOutput: "ETH",
      phase: "l2_mined",
      l2TxHash: GAS_TX,
      recipient: RECIPIENT,
      recipientAlias: "Fresh",
      recipientProvenance: "saved-recipient",
    })
    expect(result.funds).toMatchObject({
      groupId: result.groupId,
      groupLeg: "funds",
      swapOutput: "USDC",
      phase: "l2_mined",
      l2TxHash: FUNDS_TX,
      recipient: RECIPIENT,
    })

    // Each leg burns to its own escrow, and the gas leg's burn went out first.
    const calls = exitCalls(d)
    expect(calls).toHaveLength(2)
    expect(calls[0]![0].toString().toLowerCase()).toBe(result.gas!.swapEscrow!.toLowerCase())
    expect(calls[1]![0].toString().toLowerCase()).toBe(result.funds!.swapEscrow!.toLowerCase())
    expect(result.gas!.swapEscrow).not.toBe(result.funds!.swapEscrow)
    expect(result.gas!.operationId).not.toBe(result.funds!.operationId)

    const stored = getWithdrawalStore().list()
    expect(stored.map((r) => r.groupLeg).sort()).toEqual(["funds", "gas"])
    expect(new Set(stored.map((r) => r.groupId))).toEqual(new Set([result.groupId]))
  })

  it("burns each leg's amount plus its route floor, and records the burn", async () => {
    const d = deps()
    const { gas, funds } = await submitFreshAddressWithdrawal(d, INPUT, vi.fn())

    expect(gas!.rawAmount).toBe(GAS_BURN.toString())
    expect(gas!.amount).toBe(formatUnits(GAS_BURN, 18))
    expect(funds!.rawAmount).toBe(FUNDS_BURN.toString())
    expect(funds!.amount).toBe(formatUnits(FUNDS_BURN, 18))

    // The burn pays the raw figure off the persisted record.
    const [gasCall, fundsCall] = exitCalls(d)
    expect(gasCall![1]).toBe(GAS_BURN.toString())
    expect(gasCall![3].useRawAmount).toBe(true)
    expect(fundsCall![1]).toBe(FUNDS_BURN.toString())
    expect(fundsCall![3].useRawAmount).toBe(true)

    // The escrow commits to each leg's own quote, and the record keeps its estimate.
    expect(gas!.swapRelayerTip).toBe(GAS_QUOTE.relayerTip.toString())
    expect(gas!.swapEstimatedOut).toBe(GAS_QUOTE.amountOut.toString())
    expect(gas!.swapOutputDecimals).toBe(18)
    expect(funds!.swapRelayerTip).toBe(FUNDS_QUOTE.relayerTip.toString())
    expect(funds!.swapEstimatedOut).toBe(FUNDS_QUOTE.amountOut.toString())
    expect(funds!.swapOutputDecimals).toBe(6)
    expect(gas!.relayerTip).toBe(WITHDRAW_RELAYER_TIP.toString())
    expect(gas!.fpcFundingCut).toBe(CUT.toString())
  })

  it("hands the sdk the group beside the deployment, portal state and swap plan", async () => {
    const d = deps()
    const { groupId, gas, funds } = await submitFreshAddressWithdrawal(d, INPUT, vi.fn())

    const [gasCall, fundsCall] = exitCalls(d)
    expect(gasCall![3].withdrawal).toEqual({
      tuple: SWAP_TUPLE,
      portal: PORTAL_STATE,
      swap: expect.objectContaining({ escrow: gas!.swapEscrow }),
      group: { id: groupId, leg: "gas" },
    })
    expect(fundsCall![3].withdrawal).toEqual({
      tuple: SWAP_TUPLE,
      portal: PORTAL_STATE,
      swap: expect.objectContaining({ escrow: funds!.swapEscrow }),
      group: { id: groupId, leg: "funds" },
    })
    expect(gasCall![3].operationId).toBe(gas!.operationId)
    expect(fundsCall![3].operationId).toBe(funds!.operationId)
  })

  it("reports each stage with its leg and index, in order", async () => {
    const stages: string[] = []
    await submitFreshAddressWithdrawal(
      deps(),
      INPUT,
      (s) => void stages.push(`${s.index}:${s.leg}:${s.stage}`),
    )
    expect(stages).toEqual([
      "1:gas:building",
      "1:gas:proving",
      "1:gas:submitting",
      "2:funds:building",
      "2:funds:proving",
      "2:funds:submitting",
    ])
  })

  it("runs each leg as its own operation, numbered in the summary", async () => {
    const { gas, funds } = await submitFreshAddressWithdrawal(deps(), INPUT, vi.fn())
    const ops = getOperationStore()
    expect(ops.get(gas!.operationId!)?.summary).toBe("$5 to Fresh (1 of 2)")
    expect(ops.get(funds!.operationId!)?.summary).toBe("$120 to Fresh (2 of 2)")
  })

  it("screens the recipient once and reads the sponsor once per leg", async () => {
    const d = deps()
    await submitFreshAddressWithdrawal(d, INPUT, vi.fn())
    expect(d.screener.screen).toHaveBeenCalledTimes(1)
    expect(d.screener.screen).toHaveBeenCalledWith(RECIPIENT)
    expect(d.tokenService.fetchTokenInformation).toHaveBeenCalledTimes(1)
    expect(claimSponsorContext).toHaveBeenCalledTimes(2)
  })

  it("does not carry the gas leg's subscribe leg into the funds burn", async () => {
    // The gas leg mints the rail's subscription; a funds batch that subscribed again would replay
    // the nullifier, so the funds leg rides the sponsor as read after the gas leg mined.
    const subscribed = { fpcAddress: {}, policy: {}, subscribe: { gate: "registration" } }
    claimSponsorContext
      .mockResolvedValueOnce(subscribed as never)
      .mockResolvedValueOnce({ fpcAddress: {}, policy: {} } as never)
    const d = deps()
    await submitFreshAddressWithdrawal(d, INPUT, vi.fn())
    const [gasCall, fundsCall] = exitCalls(d)
    expect(gasCall![2]).toBe(subscribed)
    expect((fundsCall![2] as { subscribe?: unknown }).subscribe).toBeUndefined()
  })

  it("stops with the gas leg alone when its burn is left to chain", async () => {
    const d = deps()
    ;(d.wallet as unknown as { node: object }).node = {
      getTxReceipt: vi.fn(async () => ({ status: "pending" })),
    }
    d.tokenService.exitToL1PrivateSponsored = vi.fn(
      async (_to: unknown, _amount: unknown, _sponsor: unknown, opts: { operationId: string }) => {
        provingProgress.emitStageStart(ProvingStage.Mining, opts.operationId, GAS_TX)
        throw new Error("fetch failed")
      },
    ) as never

    const result = await submitFreshAddressWithdrawal(d, INPUT, vi.fn())

    expect(result.gas).toMatchObject({ phase: "submitting", l2TxHash: GAS_TX, groupLeg: "gas" })
    expect(result.funds).toBeUndefined()
    expect(exitCalls(d)).toHaveLength(1)
    expect(getWithdrawalStore().list()).toHaveLength(1)
  })

  it("never starts the funds leg when the gas leg fails before mining", async () => {
    const d = deps()
    d.tokenService.exitToL1PrivateSponsored = vi.fn(async () => {
      throw new Error("Passkey assertion returned no credential")
    }) as never

    await expect(submitFreshAddressWithdrawal(d, INPUT, vi.fn())).rejects.toThrow(/Passkey/)

    expect(exitCalls(d)).toHaveLength(1)
    const [record] = getWithdrawalStore().list()
    expect(getWithdrawalStore().list()).toHaveLength(1)
    expect(record).toMatchObject({ phase: "failed", groupLeg: "gas" })
  })

  it("propagates a funds-leg failure with the gas leg already mined", async () => {
    const d = deps()
    const mined = exitMock()
    d.tokenService.exitToL1PrivateSponsored = vi.fn(async (...args: unknown[]) => {
      const leg = (args[3] as { withdrawal: { group: { leg: string } } }).withdrawal.group.leg
      if (leg === "funds") throw new Error("Passkey assertion returned no credential")
      return mined(...(args as Parameters<typeof mined>))
    }) as never

    await expect(submitFreshAddressWithdrawal(d, INPUT, vi.fn())).rejects.toThrow(/Passkey/)

    const byLeg = Object.fromEntries(
      getWithdrawalStore()
        .list()
        .map((r) => [r.groupLeg, r]),
    )
    expect(byLeg.gas).toMatchObject({ phase: "l2_mined", l2TxHash: GAS_TX })
    expect(byLeg.funds).toMatchObject({ phase: "failed" })
    expect(byLeg.funds!.groupId).toBe(byLeg.gas!.groupId)
  })

  it("drops the seeded gas record on a cancel while it proves; nothing else exists", async () => {
    const d = deps()
    const cancel = (s: { leg: string; stage: string }) => {
      if (s.leg === "gas" && s.stage === "proving") throw new Error("Cancelled")
    }
    await expect(submitFreshAddressWithdrawal(d, INPUT, cancel)).rejects.toThrow(/Cancelled/)
    expect(exitCalls(d)).toHaveLength(0)
    expect(getWithdrawalStore().list()).toHaveLength(0)
  })

  it("aborts before any record exists when the screener blocks the address", async () => {
    const d = deps()
    d.screener.screen = vi.fn(async () => ({
      compliant: false,
      reason: { message: "Sanctioned address" },
    })) as never

    await expect(submitFreshAddressWithdrawal(d, INPUT, vi.fn())).rejects.toThrow(/Sanctioned/)
    expect(exitCalls(d)).toHaveLength(0)
    expect(getWithdrawalStore().list()).toHaveLength(0)
  })

  it("fails closed before any record exists when the screener throws", async () => {
    const d = deps()
    d.screener.screen = vi.fn(async () => {
      throw new Error("screener 503")
    }) as never

    await expect(submitFreshAddressWithdrawal(d, INPUT, vi.fn())).rejects.toThrow(/503/)
    expect(exitCalls(d)).toHaveLength(0)
    expect(getWithdrawalStore().list()).toHaveLength(0)
  })

  it("plans both escrows before anything persists, so a locked wallet aborts clean", async () => {
    mockSecretKey.mockResolvedValueOnce(undefined as never)
    const d = deps()
    await expect(submitFreshAddressWithdrawal(d, INPUT, vi.fn())).rejects.toThrow(/Unlock/)
    expect(exitCalls(d)).toHaveLength(0)
    expect(getWithdrawalStore().list()).toHaveLength(0)
  })
})

describe("resumeFreshAddressFunds", () => {
  const GROUP = `0x${"77".repeat(16)}` as Hex

  it("runs the funds leg alone under the given group", async () => {
    await seed({ groupId: GROUP, groupLeg: "gas", l2TxHash: GAS_TX })
    const d = deps()
    const stages: string[] = []

    const result = await resumeFreshAddressFunds(
      d,
      { ...INPUT, groupId: GROUP },
      (s) => void stages.push(`${s.index}:${s.leg}:${s.stage}`),
    )

    expect(result.groupId).toBe(GROUP)
    expect(result.gas).toBeUndefined()
    expect(result.funds).toMatchObject({
      groupId: GROUP,
      groupLeg: "funds",
      swapOutput: "USDC",
      phase: "l2_mined",
      rawAmount: FUNDS_BURN.toString(),
    })
    expect(stages).toEqual(["2:funds:building", "2:funds:proving", "2:funds:submitting"])
    const calls = exitCalls(d)
    expect(calls).toHaveLength(1)
    expect(calls[0]![3].withdrawal.group).toEqual({ id: GROUP, leg: "funds" })
    expect(getOperationStore().get(result.funds!.operationId!)?.summary).toBe(
      "$120 to Fresh (2 of 2)",
    )
    expect(getWithdrawalStore().list()).toHaveLength(2)
  })

  it("refuses while a funds leg for the group is still live", async () => {
    await seed({ groupId: GROUP, groupLeg: "gas", l2TxHash: GAS_TX })
    await seed({ groupId: GROUP, groupLeg: "funds", phase: "submitting" })
    const d = deps()

    await expect(resumeFreshAddressFunds(d, { ...INPUT, groupId: GROUP }, vi.fn())).rejects.toThrow(
      /already on its way/,
    )
    expect(exitCalls(d)).toHaveLength(0)
    expect(getWithdrawalStore().list()).toHaveLength(2)
  })

  it("runs again over a failed funds leg, leaving the failed record in place", async () => {
    await seed({ groupId: GROUP, groupLeg: "gas", l2TxHash: GAS_TX })
    await seed({ groupId: GROUP, groupLeg: "funds", phase: "failed", error: "Passkey" })
    const d = deps()

    const result = await resumeFreshAddressFunds(d, { ...INPUT, groupId: GROUP }, vi.fn())

    expect(result.funds?.phase).toBe("l2_mined")
    expect(exitCalls(d)).toHaveLength(1)
    const fundsLegs = getWithdrawalStore()
      .list()
      .filter((r) => r.groupId === GROUP && r.groupLeg === "funds")
    expect(fundsLegs.map((r) => r.phase).sort()).toEqual(["failed", "l2_mined"])
  })

  it("ignores another group's live funds leg", async () => {
    await seed({ groupId: `0x${"88".repeat(16)}` as Hex, groupLeg: "funds", phase: "submitting" })
    const d = deps()
    const result = await resumeFreshAddressFunds(d, { ...INPUT, groupId: GROUP }, vi.fn())
    expect(result.funds?.groupId).toBe(GROUP)
  })
})

describe("group id and burn amounts", () => {
  it("mints 16 random bytes as hex, fresh each time", () => {
    const a = newWithdrawalGroupId()
    const b = newWithdrawalGroupId()
    expect(a).toMatch(/^0x[0-9a-f]{32}$/)
    expect(b).toMatch(/^0x[0-9a-f]{32}$/)
    expect(a).not.toBe(b)
  })

  it("adds the floor on top of the display amount", () => {
    expect(freshLegBurnAmount("5", parseUnits("3.25", 18))).toBe(parseUnits("8.25", 18))
    expect(freshLegBurnAmount("120.5", 0n)).toBe(parseUnits("120.5", 18))
    expect(freshLegBurnAmount("0", 7n)).toBe(7n)
  })
})
