import { beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({
  session: vi.fn(),
  sourceChain: vi.fn(),
  historicTokenContext: vi.fn(),
  frozenSource: vi.fn(),
  localSource: vi.fn(),
  fromGeneration: vi.fn((runtime: unknown) => ({ converted: runtime })),
  sweptDeposits: vi.fn(),
}))

vi.mock("@obsidion/front-core", () => ({
  createMetadataMigrationSession: h.session,
  pubkeyToR1KeyArg: () => "r1",
  UpgradeActivity: { get: () => ({}) },
  SIPADepositStore: { get: () => ({}) },
  BalanceStorage: { get: () => ({}) },
  WalletSyncCoordinator: {},
}))
vi.mock("@obsidion/sdk", () => ({
  createLocalMetadataMigrationSource: h.localSource,
  FrozenMetadataMigrationSource: class {
    constructor(readonly options: unknown) {
      h.frozenSource(options)
    }
  },
  frozenRuntimeFromSourceGeneration: h.fromGeneration,
}))
vi.mock("../src/config/env", () => ({ getConfig: () => ({ network: "testnet" }) }))
vi.mock("../src/config/oxideTuple", () => ({
  l1PublicClient: () => ({ getBlockNumber: async () => 9n }),
}))
vi.mock("../src/platform/auth/useAuthenticator", () => ({ getAuthService: () => ({}) }))
vi.mock("../src/platform/storage/activeStorage", () => ({ getActiveStorageId: () => "store" }))
vi.mock("../src/platform/storage/WebStorageAdapter", () => ({ webStorage: {} }))
vi.mock("../src/platform/auth/sessionErrors", () => ({ SessionChangedError: class {} }))
vi.mock("../src/features/onboarding/oxideOnboarding", () => ({
  collectOnboardingKeys: async () => ({ secretKey: "msk", pubkeyHex: "0xpub" }),
}))
vi.mock("../src/features/onboarding/claimSponsorship", () => ({ claimSponsorContext: vi.fn() }))
vi.mock("../src/features/onboarding/rails", () => ({ RAIL_REGISTERED: "registered" }))
vi.mock("../src/features/token/oxideToken", () => ({
  portalContract: () => ({ getUnderlying: async () => ({ toString: () => "0xdai" }) }),
}))
vi.mock("../src/features/migration/historicTokenContext", () => ({
  sourceChain: h.sourceChain,
  historicTokenContext: h.historicTokenContext,
}))
vi.mock("../src/features/migration/sourceSipaSources", () => ({
  sourceSweptDeposits: h.sweptDeposits,
}))

const { createWebMetadataMigration } = await import(
  "../src/features/migration/createWebMetadataMigration"
)

const account = { getAddress: () => "0xacct" } as never
const current = { portal: "0xcurrent", rollupVersion: "7" } as never
const historic = { portal: "0xv5portal", rollupVersion: "5" } as never
const context = {
  destination: { portal: "0xdestportal", operationExecutor: "0xexecutor" },
  registered: {},
} as never

async function sourceFor() {
  await createWebMetadataMigration({
    wallet: {} as never,
    account,
    contractService: {} as never,
    toTokenService: {} as never,
    historic,
    current,
  })
  const { source } = h.session.mock.calls[0]![0]
  return source(context, "batches")
}

beforeEach(() => {
  vi.clearAllMocks()
  h.session.mockResolvedValue("session")
})

describe("createWebMetadataMigration — a source of another Aztec generation", () => {
  const runtime = { identity: "v5" }
  const refundRuntime = vi.fn(async (_o: unknown) => runtime)

  beforeEach(() => {
    h.sourceChain.mockResolvedValue({ kind: "generation", session: { refundRuntime } })
    h.sweptDeposits.mockResolvedValue({ descriptors: ["d"] })
  })

  it("refunds through the generation's runtime into the destination's executor", async () => {
    await sourceFor()
    expect(h.historicTokenContext).not.toHaveBeenCalled()
    expect(h.localSource).not.toHaveBeenCalled()
    const call = refundRuntime.mock.calls[0]![0] as {
      tuple: unknown
      tipRecipient: string
      depositDescriptors: () => Promise<unknown>
    }
    expect(call.tuple).toBe(historic)
    expect(call.tipRecipient).toBe("0xexecutor")
    await expect(call.depositDescriptors()).resolves.toEqual(["d"])
    expect(h.sweptDeposits.mock.calls[0]![0].chain).toEqual({
      kind: "generation",
      session: { refundRuntime },
    })
    expect(h.frozenSource.mock.calls[0]![0]).toMatchObject({
      batches: "batches",
      destinationAsset: "0xdai",
      runtime: { converted: runtime },
    })
  })
})

describe("createWebMetadataMigration — a source this release reads", () => {
  it("keeps the local refund runtime and its token context", async () => {
    const chain = { kind: "pxe", wallet: "w", account: "a" }
    h.sourceChain.mockResolvedValue(chain)
    h.historicTokenContext.mockResolvedValue({ tokenService: "ts", teeSigner: "tee" })
    h.localSource.mockResolvedValue("local")
    await expect(sourceFor()).resolves.toBe("local")
    expect(h.historicTokenContext).toHaveBeenCalledWith("w", "a", historic)
    expect(h.localSource.mock.calls[0]![0]).toMatchObject({
      teeSigner: "tee",
      source: { tuple: historic, tokenService: "ts" },
      sourceChain: chain,
    })
    expect(h.frozenSource).not.toHaveBeenCalled()
  })
})
