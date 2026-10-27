/**
 * The Hyperliquid route's gateway: which deployments offer it, what each network's far side is, the regional
 * declaration, and a funding up to the burn.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { Network } from "@obsidion/core/constants"
import type { PerpsFundingQuote } from "@obsidion/front-core"

const h = vi.hoisted(() => ({
  quote: vi.fn(),
  build: vi.fn(),
  runBurn: vi.fn(),
  exit: vi.fn(),
}))
const TUPLE = {
  portal: `0x${"71".repeat(20)}`,
  token: `0x${"da".repeat(20)}`,
  l2Token: `0x${"2b".repeat(32)}`,
  l2Broadcaster: `0x${"2c".repeat(32)}`,
  plainWithdrawalExecutor: `0x${"e7".repeat(20)}`,
  cctpBridgeEscrowFactory: `0x${"fc".repeat(20)}`,
  operationExecutor: `0x${"0e".repeat(20)}`,
  withdrawalSubsidy: `0x${"5b".repeat(20)}`,
  accountFactory: `0x${"af".repeat(20)}`,
}
const ACCOUNT = `0x${"4c".repeat(20)}`

vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  registerBroadcaster: async () => ({}),
}))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  quotePerpsFunding: h.quote,
  buildPerpsFunding: h.build,
}))
vi.mock("../src/config/env", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/config/env")>()),
  getConfig: () => ({ network: "sandbox", l1ChainId: 31337 }),
}))
vi.mock("../src/config/oxideTuple", () => ({
  getOxideTuple: async () => TUPLE,
  l1PublicClient: () => ({}),
}))
vi.mock("../src/features/token/oxideToken", () => ({ txAmountCap: async () => 10n ** 30n }))
vi.mock("../src/features/onboarding/claimSponsorship", () => ({
  claimSponsorContext: async () => ({ sponsor: true }),
}))
vi.mock("../src/features/operations/operations", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/features/operations/operations")>()),
  runOperation: (_meta: unknown, run: (op: unknown) => unknown) => run({ operationId: "op-1" }),
}))
vi.mock("../src/features/withdraw/withdrawGateway", () => ({
  noteSponsoredMine: () => {},
  ownSwapRecoverer: async () => ({ secret: {}, account: `0x${"ac".repeat(20)}` }),
  runBurn: h.runBurn,
  withdrawalOptions: () => ({ tuple: "source" }),
}))

const {
  fundHyperliquid,
  perpsDeployment,
  perpsEnabledOn,
  perpsFarSide,
  perpsHyperliquidApi,
  PerpsQuoteChangedError,
  readPerpsAccess,
  writePerpsAccess,
} = await import("../src/features/perps/perpsGateway")

const quoteOf = (minReceived: bigint): PerpsFundingQuote =>
  ({
    account: ACCOUNT,
    amount: 100n * 10n ** 18n,
    withdrawalFee: 0n,
    releaseTip: 1n,
    escrowTip: 2n,
    maxFee: 3n,
    minReceived,
    destination: { deliveryFee: 0n },
  } as unknown as PerpsFundingQuote)

const deps = {
  wallet: {},
  account: { getAddress: () => "aztec-account" },
  contractService: {},
  tokenService: {
    getBalance: async () => 10n ** 30n,
    fetchTokenInformation: async () => ({ symbol: "DAI", decimals: 18 }),
    exitToL1PrivateSponsored: h.exit,
  },
} as never

beforeEach(() => {
  for (const fn of Object.values(h)) fn.mockReset()
  h.build.mockReturnValue({
    escrow: `0x${"ee".repeat(20)}`,
    escrowOptions: { escrow: "escrow-eth-address" },
    cctpBridge: { route: 1 },
  })
  h.runBurn.mockImplementation(async (input: { record: object; burn: () => unknown }) => {
    await input.burn()
    return { record: { localId: "w1", ...input.record }, result: {} }
  })
})

describe("perpsDeployment", () => {
  it("offers the route only where the manifest names every contract a funding reads and pays", () => {
    expect(perpsDeployment(TUPLE as never)).toEqual({
      portal: TUPLE.portal,
      dai: TUPLE.token,
      plainWithdrawalExecutor: TUPLE.plainWithdrawalExecutor,
      cctpBridgeEscrowFactory: TUPLE.cctpBridgeEscrowFactory,
      operationExecutor: TUPLE.operationExecutor,
      withdrawalSubsidy: TUPLE.withdrawalSubsidy,
    })
    expect(
      perpsDeployment({ ...TUPLE, cctpBridgeEscrowFactory: undefined } as never),
    ).toBeUndefined()
    expect(perpsDeployment({ ...TUPLE, accountFactory: " " } as never)).toBeUndefined()
    expect(perpsDeployment(null)).toBeUndefined()
  })
})

describe("perpsEnabledOn", () => {
  it("needs the route flag everywhere, and the mainnet flag on mainnet", () => {
    expect(perpsEnabledOn(Network.SANDBOX, { enabled: true, mainnet: false })).toBe(true)
    expect(perpsEnabledOn(Network.TESTNET, { enabled: false, mainnet: true })).toBe(false)
    expect(perpsEnabledOn(Network.MAINNET, { enabled: true, mainnet: false })).toBe(false)
    expect(perpsEnabledOn(Network.MAINNET, { enabled: true, mainnet: true })).toBe(true)
  })
})

describe("perpsHyperliquidApi and perpsFarSide", () => {
  it("funds Hyperliquid's mainnet from mainnet and reads its testnet elsewhere", () => {
    expect(perpsHyperliquidApi(Network.MAINNET).chain).toBe("Mainnet")
    expect(perpsHyperliquidApi(Network.TESTNET).chain).toBe("Testnet")
  })

  it("prices a sandbox funding without Circle or Hyperliquid", async () => {
    const farSide = perpsFarSide(Network.SANDBOX)
    const destination = await farSide.destination(ACCOUNT as never)
    expect(destination).toMatchObject({ domain: 19, route: 1, deliveryFee: 0n })
    expect(await farSide.fees(destination)).toEqual([
      { finalityThreshold: 1000, minimumFee: 1, forwardFee: { low: 0n, med: 0n, high: 0n } },
    ])
  })
})

describe("the regional declaration", () => {
  it("is kept per account", () => {
    writePerpsAccess("0xAbC", { version: 1, acceptedAt: 5 })
    expect(readPerpsAccess("0xabc")).toEqual({ version: 1, acceptedAt: 5 })
    expect(readPerpsAccess("0xdef")).toBeNull()
  })
})

describe("fundHyperliquid", () => {
  it("burns into the CCTP escrow it built, and keeps the escrow args on the record", async () => {
    h.quote.mockResolvedValue(quoteOf(90n))
    const stages: string[] = []

    const record = await fundHyperliquid(deps, quoteOf(90n), (stage) => stages.push(stage))

    expect(h.quote.mock.calls[0]![1]).toEqual({ account: ACCOUNT, amount: 100n * 10n ** 18n })
    expect(h.build.mock.calls[0]![0]).toMatchObject({
      from: "aztec-account",
      recoveryAccount: `0x${"ac".repeat(20)}`,
    })
    expect(record).toMatchObject({
      recipient: `0x${"ee".repeat(20)}`,
      recipientAlias: "Hyperliquid",
      cctpBridge: { route: 1 },
      deployment: { executor: TUPLE.plainWithdrawalExecutor },
    })
    const [escrow, amount, sponsor, options] = h.exit.mock.calls[0]!
    expect([escrow, amount, sponsor]).toEqual([
      "escrow-eth-address",
      (100n * 10n ** 18n).toString(),
      { sponsor: true },
    ])
    expect(options.withdrawal).toEqual({
      tuple: "source",
      escrow: { escrow: "escrow-eth-address" },
    })
    expect(stages).toEqual(["building", "proving", "submitting"])
  })

  it("stops a funding that would deliver less than its review said, with the new quote", async () => {
    h.quote.mockResolvedValue(quoteOf(80n))

    const refused = fundHyperliquid(deps, quoteOf(90n), () => {})

    await expect(refused).rejects.toBeInstanceOf(PerpsQuoteChangedError)
    await expect(refused).rejects.toMatchObject({ quote: { minReceived: 80n } })
    expect(h.runBurn).not.toHaveBeenCalled()
  })
})
