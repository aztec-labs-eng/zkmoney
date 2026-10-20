import { beforeEach, describe, expect, it, vi } from "vitest"
import type { Address } from "viem"
import type { OxideEnvTuple } from "@obsidion/core/types"

const sdk = vi.hoisted(() => ({
  quoteSkyReleaseTip: vi.fn(),
  quoteSkyEscrowTip: vi.fn(),
  readWithdrawalExecutor: vi.fn(),
  assertExecutorServesPortal: vi.fn((executor: { portal: string }, portal: string) => {
    if (executor.portal.toLowerCase() !== portal.toLowerCase()) throw new Error("serves portal")
  }),
}))
vi.mock("@obsidion/sdk", () => ({
  ...sdk,
  SkyTipExceedsFundingError: class SkyTipExceedsFundingError extends RangeError {
    constructor(readonly tip: { relayerTip: bigint }, readonly escrowFunding: bigint) {
      super("tip exceeds funding")
    }
  },
}))

import { SkyTipExceedsFundingError } from "@obsidion/sdk"
import {
  SavingsFeeError,
  quoteSavingsMove,
  resolveSkyFactory,
} from "../../../src/core/services/savings/savingsMoveQuote"

const DAI = "0x00000000000000000000000000000000000000d1" as Address
const SUSDS = "0x00000000000000000000000000000000000000d2" as Address
const MAIN_PORTAL = "0x00000000000000000000000000000000000000aa" as Address
const SKY_PORTAL = "0x00000000000000000000000000000000000000bb" as Address
const FACTORY = "0x00000000000000000000000000000000000000ff" as Address
const MAIN_EXECUTOR = "0x00000000000000000000000000000000000000e1" as Address
const SKY_EXECUTOR = "0x00000000000000000000000000000000000000e2" as Address
const BENEFICIARY = "0x00000000000000000000000000000000000000be" as Address
const ONE = 10n ** 18n
/** Main's plain withdrawal executor fee; the Sky withdrawal executor takes none. */
const FEE = ONE / 10n
const STALE = new Error("price feed 0xfeed is stale: answer is 3601s old, max age is 3600s")

const tuple = (portal: Address, extra: Partial<OxideEnvTuple> = {}): OxideEnvTuple =>
  ({
    portal,
    withdrawalSubsidy: `0x${"1".repeat(40)}`,
    operationExecutor: `0x${"2".repeat(40)}`,
    l2Broadcaster: `0x${"3".repeat(64)}`,
    ...extra,
  } as OxideEnvTuple)

const deployments = {
  main: tuple(MAIN_PORTAL, { skyEscrowFactory: FACTORY, plainWithdrawalExecutor: MAIN_EXECUTOR }),
  savings: tuple(SKY_PORTAL, { plainWithdrawalExecutor: SKY_EXECUTOR }),
}

const executors = {
  [MAIN_EXECUTOR]: {
    address: MAIN_EXECUTOR,
    kind: "plain",
    portal: MAIN_PORTAL,
    fee: FEE,
    beneficiary: BENEFICIARY,
  },
  [SKY_EXECUTOR]: { address: SKY_EXECUTOR, kind: "sky", portal: SKY_PORTAL, fee: 0n },
}

/** The factory's constants and a vault where one share redeems for 1.05 DAI. */
const client = {
  readContract: vi.fn(async ({ functionName, args }: { functionName: string; args?: bigint[] }) => {
    switch (functionName) {
      case "DAI":
        return DAI
      case "DAI_PORTAL":
        return MAIN_PORTAL
      case "SUSDS":
        return SUSDS
      case "SUSDS_PORTAL":
        return SKY_PORTAL
      case "convertToAssets":
        return (args![0] * 105n) / 100n
    }
    throw new Error(functionName)
  }),
} as never

const factory = { address: FACTORY, dai: DAI, sUsds: SUSDS }

beforeEach(() => {
  sdk.quoteSkyReleaseTip.mockResolvedValue({ relayerTip: ONE, subsidy: 0n })
  sdk.quoteSkyEscrowTip.mockResolvedValue({ relayerTip: ONE / 2n })
  sdk.readWithdrawalExecutor
    .mockReset()
    .mockImplementation(async (_client, address: Address) => executors[address])
})

describe("resolveSkyFactory", () => {
  it("takes the manifest's factory when it moves between this wallet's portals", async () => {
    await expect(resolveSkyFactory(client, deployments)).resolves.toEqual(factory)
  })

  it("refuses a factory wired to other portals", async () => {
    const other = { ...deployments, savings: tuple(`0x${"9".repeat(40)}` as Address) }
    await expect(resolveSkyFactory(client, other)).rejects.toThrow(/not this wallet's deployments/)
  })

  it("needs a factory on one of the two entries", async () => {
    const none = { main: tuple(MAIN_PORTAL), savings: deployments.savings }
    await expect(resolveSkyFactory(client, none)).rejects.toThrow(/no Sky escrow factory/)
  })
})

describe("quoteSavingsMove", () => {
  it("prices a move in: main's executor fee and the release tip off the burn, the escrow tip off the run", async () => {
    const quote = await quoteSavingsMove({ client, deployments, factory }, "in", 100n * ONE)
    expect(quote.unit).toBe(DAI)
    expect(quote.value).toBe(100n * ONE)
    expect(quote.withdrawalFee).toBe(FEE)
    expect(quote.feeBeneficiary).toBe(BENEFICIARY)
    expect(sdk.readWithdrawalExecutor).toHaveBeenCalledWith(client, MAIN_EXECUTOR, "plain")
    expect(quote.escrowFunding).toBe(100n * ONE - FEE - ONE)
    expect(quote.net).toBe(quote.escrowFunding - ONE / 2n)
    expect(quote.fee).toBe(quote.value - quote.net)
    expect(sdk.quoteSkyReleaseTip).toHaveBeenCalledWith(
      client,
      deployments.main.withdrawalSubsidy,
      0,
    )
    expect(sdk.quoteSkyEscrowTip.mock.calls[0][1]).toEqual({
      skyEscrowFactory: FACTORY,
      operationExecutor: deployments.main.operationExecutor,
      dai: DAI,
      withdrawalSubsidy: deployments.main.withdrawalSubsidy,
    })
  })

  it("prices a move out in DAI through the Sky executor, which charges no fee", async () => {
    const quote = await quoteSavingsMove({ client, deployments, factory }, "out", 100n * ONE)
    expect(quote.unit).toBe(DAI)
    expect(quote.value).toBe(105n * ONE)
    expect(sdk.readWithdrawalExecutor).toHaveBeenCalledWith(client, SKY_EXECUTOR, "sky")
    expect(quote.withdrawalFee).toBe(0n)
    expect(quote).not.toHaveProperty("feeBeneficiary")
    expect(quote.escrowFunding).toBe(105n * ONE - ONE)
    expect(quote.net).toBe(105n * ONE - ONE - ONE / 2n)
    expect(sdk.quoteSkyReleaseTip).toHaveBeenCalledWith(
      client,
      deployments.savings.withdrawalSubsidy,
      1,
    )
  })

  it("nets whatever fee the source executor reports, either way", async () => {
    sdk.readWithdrawalExecutor.mockResolvedValueOnce({ ...executors[SKY_EXECUTOR], fee: FEE })
    const quote = await quoteSavingsMove({ client, deployments, factory }, "out", 100n * ONE)
    expect(quote.escrowFunding).toBe(105n * ONE - FEE - ONE)
    expect(quote.fee).toBe(FEE + ONE + ONE / 2n)
  })

  it("refuses an executor that serves another portal", async () => {
    sdk.readWithdrawalExecutor.mockResolvedValueOnce({
      ...executors[MAIN_EXECUTOR],
      portal: SKY_PORTAL,
    })
    await expect(
      quoteSavingsMove({ client, deployments, factory }, "in", 100n * ONE),
    ).rejects.toThrow(/serves portal/)
  })

  it("takes the release tip net of its subsidy and nets it no further", async () => {
    sdk.quoteSkyReleaseTip.mockResolvedValueOnce({ relayerTip: ONE, subsidy: ONE / 4n })
    const quote = await quoteSavingsMove({ client, deployments, factory }, "in", 100n * ONE)
    expect(quote.releaseTip).toBe(ONE)
    expect(quote.escrowFunding).toBe(100n * ONE - FEE - ONE)
  })

  it("fails on a stale feed rather than quoting without it", async () => {
    sdk.quoteSkyReleaseTip.mockRejectedValueOnce(STALE)
    await expect(
      quoteSavingsMove({ client, deployments, factory }, "out", 100n * ONE),
    ).rejects.toBe(STALE)
    sdk.quoteSkyEscrowTip.mockRejectedValueOnce(STALE)
    await expect(quoteSavingsMove({ client, deployments, factory }, "in", 100n * ONE)).rejects.toBe(
      STALE,
    )
  })

  it("names the fee an amount cannot pay", async () => {
    const short = await quoteSavingsMove({ client, deployments, factory }, "in", ONE).catch(
      (e: unknown) => e,
    )
    expect(short).toBeInstanceOf(SavingsFeeError)
    expect((short as SavingsFeeError).fee).toBe(FEE + ONE)
    sdk.quoteSkyEscrowTip.mockRejectedValueOnce(
      new SkyTipExceedsFundingError({ relayerTip: 3n * ONE } as never, 2n * ONE),
    )
    const err = await quoteSavingsMove({ client, deployments, factory }, "in", 3n * ONE).catch(
      (e: unknown) => e,
    )
    expect(err).toBeInstanceOf(SavingsFeeError)
    expect((err as SavingsFeeError).fee).toBe(FEE + ONE + 3n * ONE)
  })
})
