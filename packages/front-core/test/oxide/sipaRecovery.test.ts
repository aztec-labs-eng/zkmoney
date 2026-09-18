import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  buildRecoverErc20Digest: vi.fn(),
  buildSipaRecoverCall: vi.fn(),
  deriveRecoveryCommitment: vi.fn(),
  accountPersonalSignHash: vi.fn(),
  buildDepositIntent: vi.fn(),
}))

vi.mock("../../src/core/services/deposits/sipa/recoverySignature", () => ({
  buildRecoverErc20Digest: mocks.buildRecoverErc20Digest,
}))
vi.mock("@oxide/l1-contracts", () => ({
  accountPersonalSignHash: mocks.accountPersonalSignHash,
}))
vi.mock("@obsidion/sdk", () => ({
  buildSipaRecoverCall: mocks.buildSipaRecoverCall,
  buildDepositIntent: mocks.buildDepositIntent,
  deriveRecoveryCommitment: mocks.deriveRecoveryCommitment,
}))
vi.mock("@aztec/aztec.js/fields", () => ({
  Fr: { fromHexString: (value: string) => ({ toString: () => value }) },
}))
vi.mock("@aztec/foundation/eth-address", () => ({
  EthAddress: { fromString: (value: string) => ({ toString: () => value.toLowerCase() }) },
}))

import { runSipaRecovery } from "../../src/oxide/sipaRecovery"

const SIPA = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
const ACCOUNT = "0xfd9df8ea9d7350063da52e60e7e1b6d78449786a"
const PERSONAL_SIGN_HASH = `0x${"7e".repeat(32)}`
const TARGET = "0x2e45a4e5d9100a4e8cb94f81257b5a1eba05a29b"
const TOKEN = "0x163a94b604dfcee8fac53ea6d24db032e8f5cd6b"
const HASH = `0x${"ab".repeat(32)}`

function makeDeps(overrides: Record<string, unknown> = {}) {
  const store = { get: vi.fn(() => null), upsert: vi.fn(async () => undefined) }
  const deps = {
    record: {
      sipaAddress: SIPA,
      phase: "recoverable",
      messageSecret: `0x${"11".repeat(32)}`,
      recoveryAccount: ACCOUNT,
      tokenAddress: undefined,
    },
    bootstrap: { sign: vi.fn(async () => `0x${"cd".repeat(65)}`) },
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
  mocks.buildRecoverErc20Digest.mockReturnValue(Buffer.alloc(32, 1))
  mocks.accountPersonalSignHash.mockReturnValue(PERSONAL_SIGN_HASH)
  mocks.buildSipaRecoverCall.mockReturnValue({ to: SIPA, data: "0xdeadbeef" })
})

describe("runSipaRecovery", () => {
  it("derives, signs, submits, waits, and flips the record to recovered", async () => {
    const { deps, store, send } = makeDeps()
    const hash = await runSipaRecovery(deps)

    expect(hash).toBe(HASH)
    // The account validates the ERC-7739 wrapper, so that — not the bare digest — is what is signed.
    expect(mocks.accountPersonalSignHash).toHaveBeenCalledWith(ACCOUNT, 11155111, `0x${"01".repeat(32)}`)
    expect(deps.bootstrap.sign).toHaveBeenCalledWith({ hash: PERSONAL_SIGN_HASH })
    expect(mocks.buildSipaRecoverCall).toHaveBeenCalledWith(
      expect.objectContaining({
        deployed: true,
        recover: expect.objectContaining({
          sipa: SIPA,
          sharedSecretSalt: `0x${"11".repeat(32)}`,
          account: ACCOUNT,
          target: TARGET,
          token: TOKEN,
          nonce: `0x${"07".repeat(32)}`,
        }),
      }),
    )
    expect(send).toHaveBeenCalledWith(SIPA, "0xdeadbeef")
    expect(store.upsert).toHaveBeenLastCalledWith(SIPA, {
      phase: "recovered",
      recoveryTxHash: HASH,
      tokenAddress: TOKEN,
    })
  })

  it("names the token it moved on the recovered record, with the display the caller pinned", async () => {
    const recordToken = "0x1111111111111111111111111111111111111111"
    const { deps, store } = makeDeps({
      record: {
        sipaAddress: SIPA,
        phase: "recoverable",
        messageSecret: `0x${"11".repeat(32)}`,
        recoveryAccount: ACCOUNT,
        tokenAddress: recordToken,
        tokenSymbol: "DAI",
        tokenDecimals: 18,
      },
    })
    await runSipaRecovery(deps)
    expect(store.upsert).toHaveBeenLastCalledWith(SIPA, {
      phase: "recovered",
      recoveryTxHash: HASH,
      tokenAddress: recordToken,
      tokenSymbol: "DAI",
      tokenDecimals: 18,
    })
  })

  it("stamps the submitted hash on the record before waiting for its receipt", async () => {
    const { deps, store } = makeDeps({
      waitForReceipt: vi.fn(() => new Promise<boolean>(() => {})),
    })
    const pending = runSipaRecovery(deps)
    await vi.waitFor(() => expect(store.upsert).toHaveBeenCalled())
    expect(store.upsert).toHaveBeenCalledWith(SIPA, {
      phase: "recoverable",
      recoveryTxHash: HASH,
    })
    expect(store.upsert).toHaveBeenCalledTimes(1)
    void pending
  })

  it("stamps the hash on the record's live phase, not the one captured before signing", async () => {
    const { deps, store } = makeDeps({
      waitForReceipt: vi.fn(() => new Promise<boolean>(() => {})),
    })
    store.get.mockReturnValue({ phase: "claimed" } as never)
    const pending = runSipaRecovery(deps)
    await vi.waitFor(() => expect(store.upsert).toHaveBeenCalled())
    expect(store.upsert).toHaveBeenCalledWith(SIPA, { phase: "claimed", recoveryTxHash: HASH })
    void pending
  })

  it("fails closed before signing when the authorizing account has no code", async () => {
    // `isValidSignature` cannot answer from a codeless address, so the recovery would revert.
    const { deps, store, send } = makeDeps({
      deployment: {
        readDeployed: vi.fn(async () => false),
        candidates: [],
        predict: vi.fn(async () => SIPA),
      },
    })
    await expect(runSipaRecovery(deps)).rejects.toThrow(/is not deployed yet/)
    expect(send).not.toHaveBeenCalled()
    expect(store.upsert).not.toHaveBeenCalled()
  })

  it("fails closed on a record written before account-authorized recovery", async () => {
    const { deps, send } = makeDeps({
      record: {
        sipaAddress: SIPA,
        phase: "recoverable",
        messageSecret: `0x${"11".repeat(32)}`,
        tokenAddress: undefined,
      },
    })
    await expect(runSipaRecovery(deps)).rejects.toThrow(/predates account-authorized recovery/)
    expect(send).not.toHaveBeenCalled()
  })

  it("does not mark recovered when the transaction reverts", async () => {
    const { deps, store } = makeDeps({ waitForReceipt: vi.fn(async () => false) })
    await expect(runSipaRecovery(deps)).rejects.toThrow(/reverted/)
    expect(store.upsert).not.toHaveBeenCalledWith(
      SIPA,
      expect.objectContaining({ phase: "recovered" }),
    )
  })

  it("prefers the record's own token over the fallback", async () => {
    const recordToken = "0x1111111111111111111111111111111111111111"
    const { deps } = makeDeps({
      record: {
        sipaAddress: SIPA,
        messageSecret: `0x${"11".repeat(32)}`,
        recoveryAccount: ACCOUNT,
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
        readDeployed: vi.fn(async (a: string) => a.toLowerCase() === ACCOUNT.toLowerCase()),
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
        readDeployed: vi.fn(async (a: string) => a.toLowerCase() === ACCOUNT.toLowerCase()),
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
