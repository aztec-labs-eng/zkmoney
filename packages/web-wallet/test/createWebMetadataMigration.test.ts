import { beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({
  session: vi.fn(),
  sourceChain: vi.fn(),
  historicTokenContext: vi.fn(),
  frozenSource: vi.fn(),
  localSource: vi.fn(),
  fromGeneration: vi.fn((runtime: unknown) => ({ converted: runtime })),
  sweptDeposits: vi.fn(),
  savingsDeposits: vi.fn(async () => [] as unknown[]),
  updateBalance: vi.fn(),
  readSavingsPrice: vi.fn(),
  readSavingsVault: vi.fn(),
  savingsValue: vi.fn(),
}))
const passkey = vi.hoisted(() => {
  const sign = vi.fn(async (..._args: unknown[]) => "assertion")
  class WebAuthnAlphaAuthProvider {
    signChallenge = sign
  }
  return { sign, WebAuthnAlphaAuthProvider }
})

vi.mock("@obsidion/front-core", () => ({
  createMetadataMigrationSession: h.session,
  pubkeyToR1KeyArg: () => "r1",
  UpgradeActivity: { get: () => ({}) },
  SIPADepositStore: { get: () => ({}) },
  BalanceStorage: { get: () => ({ updateBalance: h.updateBalance }) },
  readSavingsPrice: h.readSavingsPrice,
  readSavingsVault: h.readSavingsVault,
  savingsValue: h.savingsValue,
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
  WebAuthnAlphaAuthProvider: passkey.WebAuthnAlphaAuthProvider,
}))
vi.mock("../src/config/env", () => ({
  getConfig: () => ({ network: "testnet", oxideProfile: { portal: "0xcurrent" } }),
}))
vi.mock("../src/config/oxideTuple", () => ({
  l1PublicClient: () => ({ getBlockNumber: async () => 9n }),
  getRetiredRollupSources: async () => [historic],
  getFeeTokenBridgeTuple: async () => current,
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
vi.mock("../src/features/migration/sourceSavingsDeposits", () => ({
  sourceSavingsDeposits: h.savingsDeposits,
}))
vi.mock("../src/features/migration/sourceSipaSources", () => ({
  sourceSweptDeposits: h.sweptDeposits,
}))
vi.mock("../src/features/migration/oldVersionBalance", () => ({
  oldVersionScope: () => "old-scope",
}))

const { createWebMetadataMigration } = await import(
  "../src/features/migration/createWebMetadataMigration"
)

const auth = { provider: undefined as unknown }
const account = { getAddress: () => "0xacct", getAuthProvider: () => auth.provider } as never
const current = { portal: "0xcurrent", rollupVersion: "7" } as never
const historic = { portal: "0xv5portal", rollupVersion: "5", l2Token: "0xsource-token" } as never
const migration = { executor: "0xmigration-executor", subsidy: "0xsubsidy", payoutToken: "0xdai" }
const context = {
  destination: { portal: "0xdestportal", operationExecutor: "0xexecutor" },
  registered: {},
  migration,
}
/** The saved-approval wrapper; it marks each challenge it passes on. */
const savedRefundSigner = vi.fn(
  (sign: (challenge: Buffer, opts?: unknown) => Promise<unknown>) =>
    (challenge: Buffer, opts?: unknown) =>
      sign(Buffer.concat([Buffer.from("saved:"), challenge]), opts),
)

async function sourceFor(destination = current, sourceContext: object = context) {
  await createWebMetadataMigration({
    wallet: {} as never,
    account,
    contractService: {} as never,
    toTokenService: {} as never,
    historic,
    current: destination,
  })
  const { source } = h.session.mock.calls[0]![0]
  return source(sourceContext, "batches", savedRefundSigner)
}

beforeEach(() => {
  vi.clearAllMocks()
  h.session.mockResolvedValue("session")
  auth.provider = new passkey.WebAuthnAlphaAuthProvider()
})

describe("createWebMetadataMigration — a source of another Aztec generation", () => {
  const runtime = { identity: "v5" }
  const refundRuntime = vi.fn(async (_o: unknown) => runtime)

  beforeEach(() => {
    h.sourceChain.mockResolvedValue({ kind: "generation", session: { refundRuntime } })
    h.sweptDeposits.mockResolvedValue({ descriptors: ["d"] })
    h.savingsDeposits.mockResolvedValue([])
  })

  it("passes Savings deposits into the generation refund runtime and refreshes them on retry", async () => {
    const deposit = { messageKey: "sky-deposit", amount: "40000000000000000000" }
    h.savingsDeposits.mockResolvedValueOnce([deposit]).mockResolvedValueOnce([])
    h.sweptDeposits.mockResolvedValue({ descriptors: [] })
    await sourceFor()
    const call = refundRuntime.mock.calls.at(-1)![0] as { depositDescriptors(): Promise<unknown> }
    await expect(call.depositDescriptors()).resolves.toEqual([deposit])
    await expect(call.depositDescriptors()).resolves.toEqual([])
  })

  it("refunds through the generation's runtime to the destination's migration executor", async () => {
    await sourceFor()
    expect(h.historicTokenContext).not.toHaveBeenCalled()
    expect(h.localSource).not.toHaveBeenCalled()
    const call = refundRuntime.mock.calls[0]![0] as {
      tuple: unknown
      depositDescriptors: () => Promise<unknown>
    }
    expect(call.tuple).toBe(historic)
    expect(call).not.toHaveProperty("tipRecipient")
    await expect(call.depositDescriptors()).resolves.toEqual(["d"])
    expect(h.sweptDeposits.mock.calls[0]![0].chain).toEqual({
      kind: "generation",
      session: { refundRuntime },
    })
    expect(h.frozenSource.mock.calls[0]![0]).toMatchObject({
      batches: "batches",
      destinationAsset: "0xdai",
      runtime: { converted: runtime },
      migration,
    })
    expect(h.session.mock.calls[0]![0]).toMatchObject({ sourcePortal: "0xv5portal" })
  })

  it("signs each refund with the account's passkey through the saved approvals", async () => {
    await sourceFor()
    const call = refundRuntime.mock.calls[0]![0] as {
      signRefund(challenge: Uint8Array): Promise<unknown>
    }
    expect(savedRefundSigner).toHaveBeenCalledOnce()
    await expect(call.signRefund(new Uint8Array([1, 2]))).resolves.toBe("assertion")
    expect(passkey.sign).toHaveBeenCalledWith(
      Buffer.concat([Buffer.from("saved:"), Buffer.from([1, 2])]),
      undefined,
    )
  })

  it("refuses an account whose refunds no passkey approves", async () => {
    auth.provider = {}
    await expect(sourceFor()).rejects.toThrow("approved with the account's passkey")
    expect(refundRuntime).not.toHaveBeenCalled()
  })

  it("still reads the old version when the destination lists no migration executor for it", async () => {
    const { migration: _, ...withoutExecutor } = context
    await sourceFor(current, withoutExecutor)
    expect(h.frozenSource).toHaveBeenCalledTimes(1)
    expect(h.frozenSource.mock.calls[0]![0]).not.toHaveProperty("migration")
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
      migration,
    })
    expect(h.frozenSource).not.toHaveBeenCalled()
  })

  it("still reads the old version when the destination lists no migration executor for it", async () => {
    h.sourceChain.mockResolvedValue({ kind: "pxe", wallet: "w", account: "a" })
    h.historicTokenContext.mockResolvedValue({ tokenService: "ts", teeSigner: "tee" })
    h.localSource.mockResolvedValue("local")
    const { migration: _, ...withoutExecutor } = context
    await expect(sourceFor(current, withoutExecutor)).resolves.toBe("local")
    expect(h.localSource.mock.calls[0]![0]).not.toHaveProperty("migration")
  })
})

describe("createWebMetadataMigration — retired holdings", () => {
  beforeEach(() => {
    h.sourceChain.mockResolvedValue({ kind: "pxe", wallet: "w", account: "a" })
    h.historicTokenContext.mockResolvedValue({ tokenService: "ts", teeSigner: "tee" })
  })

  it("keeps the pinned deployment's holdings in DAI units", async () => {
    await sourceFor()
    await h.session.mock.calls[0]![0].holdings(10n, 9n)
    expect(h.updateBalance).toHaveBeenCalledWith(expect.any(String), "0xsource-token", 10n, 9n, {
      strict: true,
    })
    expect(h.readSavingsPrice).not.toHaveBeenCalled()
  })

  it("records a savings destination's holdings at its share price", async () => {
    h.readSavingsVault.mockResolvedValue("0xvault")
    h.readSavingsPrice.mockResolvedValue({ sharePrice: 120n })
    h.savingsValue.mockReturnValue(12n)
    await sourceFor({ portal: "0xsavings" } as never)
    await h.session.mock.calls[0]![0].holdings(10n, 9n)
    expect(h.readSavingsVault).toHaveBeenCalledWith(expect.anything(), "0xsavings")
    expect(h.readSavingsPrice).toHaveBeenCalledWith(expect.anything(), "0xvault")
    expect(h.savingsValue).toHaveBeenCalledWith(10n, 120n)
    expect(h.updateBalance).toHaveBeenCalledWith(expect.any(String), "0xsource-token", 12n, 9n, {
      strict: true,
    })
  })
})

describe("asset and metadata destinations", () => {
  it("keeps the fee-token registration bridge beside the Savings destination", async () => {
    h.sourceChain.mockResolvedValue({ kind: "generation", session: {} })
    const savings = { portal: "0xsavings", rollupVersion: "7" } as never
    await createWebMetadataMigration({
      wallet: {} as never,
      account,
      contractService: {} as never,
      toTokenService: {} as never,
      historic,
      current: savings,
    })
    const options = h.session.mock.calls[0]![0]
    expect(options.current).toBe(savings)
    expect(options.metadataCurrent).toBe(current)
  })
})

it("passes an ordinary-recovery queue role through to the shared session", async () => {
  h.sourceChain.mockResolvedValue({ kind: "generation", session: {} })
  await createWebMetadataMigration({
    wallet: {} as never,
    account,
    contractService: {} as never,
    toTokenService: {} as never,
    historic,
    current,
    recoveryOnly: true,
  })
  expect(h.session.mock.calls[0]![0]).toMatchObject({ recoveryOnly: true })
})
