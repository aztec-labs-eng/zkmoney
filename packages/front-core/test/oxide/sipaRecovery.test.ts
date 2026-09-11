import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  deriveRecoveryAddress: vi.fn(),
  deriveRecoveryPrivateKey: vi.fn(),
  buildRecoverErc20Digest: vi.fn(),
  signSipaRecovery: vi.fn(),
  buildSipaRecoverCall: vi.fn(),
}))

vi.mock("../../src/core/services/deposits/sipa/recoverySignature", () => ({
  buildRecoverErc20Digest: mocks.buildRecoverErc20Digest,
  signSipaRecovery: mocks.signSipaRecovery,
}))
vi.mock("../../src/core/services/deposits/sipa/stealth", () => ({
  deriveRecoveryAddress: mocks.deriveRecoveryAddress,
  deriveRecoveryPrivateKey: mocks.deriveRecoveryPrivateKey,
}))
vi.mock("@obsidion/sdk", () => ({
  buildSipaRecoverCall: mocks.buildSipaRecoverCall,
}))
vi.mock("@aztec/aztec.js/fields", () => ({
  Fr: { fromHexString: (value: string) => ({ toString: () => value }) },
}))
vi.mock("@aztec/foundation/eth-address", () => ({
  EthAddress: { fromString: (value: string) => ({ toString: () => value.toLowerCase() }) },
}))

import { runSipaRecovery, sipaDeployArgCandidates } from "../../src/oxide/sipaRecovery"

const SIPA = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
const RECOVERY = "0xfd9df8ea9d7350063da52e60e7e1b6d78449786a"
const TARGET = "0x2e45a4e5d9100a4e8cb94f81257b5a1eba05a29b"
const TOKEN = "0x163a94b604dfcee8fac53ea6d24db032e8f5cd6b"
const HASH = `0x${"ab".repeat(32)}`

function makeDeps(overrides: Record<string, unknown> = {}) {
  const store = { upsert: vi.fn(async () => undefined) }
  const deps = {
    record: {
      sipaAddress: SIPA,
      messageSecret: `0x${"11".repeat(32)}`,
      recoveryAddress: RECOVERY,
      tokenAddress: undefined,
    },
    stealthKey: { scalar: 0x5eedn, publicKey: { x: 1n, y: 2n } },
    target: TARGET,
    token: TOKEN,
    chainId: 11155111,
    deployment: {
      readDeployed: vi.fn(async () => true),
      candidates: [],
      predict: vi.fn(async () => "0x0000000000000000000000000000000000000000"),
    },
    sendTransaction: vi.fn(async () => HASH),
    waitForReceipt: vi.fn(async () => true),
    store,
    makeNonce: () => new Uint8Array(32).fill(7),
    ...overrides,
  }
  return { deps: deps as never, store, send: deps.sendTransaction as ReturnType<typeof vi.fn> }
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset()
  mocks.deriveRecoveryAddress.mockReturnValue({ toString: () => RECOVERY })
  mocks.deriveRecoveryPrivateKey.mockReturnValue(0xfeedn)
  mocks.buildRecoverErc20Digest.mockReturnValue(Buffer.alloc(32, 1))
  mocks.signSipaRecovery.mockReturnValue(`0x${"cd".repeat(65)}`)
  mocks.buildSipaRecoverCall.mockReturnValue({ to: SIPA, data: "0xdeadbeef" })
})

describe("runSipaRecovery", () => {
  it("derives, signs, submits, waits, and flips the record to recovered", async () => {
    const { deps, store, send } = makeDeps()
    const hash = await runSipaRecovery(deps)

    expect(hash).toBe(HASH)
    expect(mocks.deriveRecoveryPrivateKey).toHaveBeenCalledWith(
      0x5eedn,
      expect.objectContaining({ toString: expect.any(Function) }),
    )
    expect(mocks.signSipaRecovery).toHaveBeenCalledWith(expect.any(Buffer), 0xfeedn)
    expect(mocks.buildSipaRecoverCall).toHaveBeenCalledWith(
      expect.objectContaining({
        deployed: true,
        recover: expect.objectContaining({
          sipa: SIPA,
          target: TARGET,
          token: TOKEN,
          nonce: `0x${"07".repeat(32)}`,
        }),
      }),
    )
    expect(send).toHaveBeenCalledWith(SIPA, "0xdeadbeef")
    expect(store.upsert).toHaveBeenCalledWith(SIPA, {
      phase: "recovered",
      recoveryTxHash: HASH,
    })
  })

  it("fails closed before signing when the derived recovery address mismatches", async () => {
    mocks.deriveRecoveryAddress.mockReturnValue({
      toString: () => "0x9999999999999999999999999999999999999999",
    })
    const { deps, store, send } = makeDeps()
    await expect(runSipaRecovery(deps)).rejects.toThrow(/does not match/)
    expect(send).not.toHaveBeenCalled()
    expect(store.upsert).not.toHaveBeenCalled()
  })

  it("does not mark recovered when the transaction reverts", async () => {
    const { deps, store } = makeDeps({ waitForReceipt: vi.fn(async () => false) })
    await expect(runSipaRecovery(deps)).rejects.toThrow(/reverted/)
    expect(store.upsert).not.toHaveBeenCalled()
  })

  it("prefers the record's own token over the fallback", async () => {
    const recordToken = "0x1111111111111111111111111111111111111111"
    const { deps } = makeDeps({
      record: {
        sipaAddress: SIPA,
        messageSecret: `0x${"11".repeat(32)}`,
        recoveryAddress: RECOVERY,
        tokenAddress: recordToken,
      },
    })
    await runSipaRecovery(deps)
    expect(mocks.buildSipaRecoverCall).toHaveBeenCalledWith(
      expect.objectContaining({ recover: expect.objectContaining({ token: recordToken }) }),
    )
  })

  it("fails closed on an undeployed SIPA no candidate predicts, without submitting", async () => {
    const { deps, store, send } = makeDeps({
      deployment: {
        readDeployed: vi.fn(async () => false),
        candidates: [{ sipaFactory: TARGET, args: { resweepable: true } }],
        predict: vi.fn(async () => "0x9999999999999999999999999999999999999999"),
      },
    })
    await expect(runSipaRecovery(deps)).rejects.toThrow(/has not been deployed/)
    expect(send).not.toHaveBeenCalled()
    expect(store.upsert).not.toHaveBeenCalled()
  })

  it("deploy-and-recovers an undeployed SIPA through the predicted candidate", async () => {
    const candidate = { sipaFactory: TARGET, args: { resweepable: false } }
    const decoy = { sipaFactory: TARGET, args: { resweepable: true } }
    const predict = vi.fn(async (c: { args: { resweepable: boolean } }) =>
      c.args.resweepable ? "0x9999999999999999999999999999999999999999" : SIPA,
    )
    const { deps } = makeDeps({
      deployment: {
        readDeployed: vi.fn(async () => false),
        candidates: [decoy, candidate],
        predict,
      },
    })
    await runSipaRecovery(deps)
    expect(mocks.buildSipaRecoverCall).toHaveBeenCalledWith(
      expect.objectContaining({
        deployed: false,
        sipaFactory: candidate.sipaFactory,
        deployArgs: candidate.args,
      }),
    )
  })
})

describe("sipaDeployArgCandidates for a registration record", () => {
  const FACTORY = "0x1111111111111111111111111111111111111111"
  const POOL = "0x2222222222222222222222222222222222222222"
  const REG_IMPL = "0x3333333333333333333333333333333333333333"
  const INTENT = `0x${"77".repeat(32)}`
  const record = {
    recipientHash: `0x${"ab".repeat(32)}`,
    recoveryAddress: RECOVERY,
    intent: "registration" as const,
    intentHash: INTENT,
  }
  const deployment = (registrationImplementation?: string) => ({
    sipaFactory: FACTORY as never,
    pool: POOL as never,
    rollupVersion: 7n,
    implementation: "0x4444444444444444444444444444444444444444" as never,
    registrationImplementation: registrationImplementation as never,
  })

  it("rebuilds the address from the stored intent hash on each generation's registration implementation", () => {
    expect(sipaDeployArgCandidates(record, [deployment(REG_IMPL)])).toEqual([
      {
        sipaFactory: FACTORY,
        args: {
          implementation: REG_IMPL,
          intentHash: INTENT,
          recoveryAddress: RECOVERY,
          rollupVersion: 7n,
          depositPool: POOL,
          resweepable: false,
        },
      },
    ])
  })

  it("offers nothing on a generation without a registration implementation", () => {
    expect(sipaDeployArgCandidates(record, [deployment(undefined)])).toEqual([])
  })

  it("offers nothing for a registration record that never stored its intent hash", () => {
    expect(
      sipaDeployArgCandidates({ ...record, intentHash: undefined }, [deployment(REG_IMPL)]),
    ).toEqual([])
  })
})
