import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  deriveRecoveryAddress: vi.fn(),
  deriveRecoveryPrivateKey: vi.fn(),
  buildRecoverErc20Digest: vi.fn(),
  signSipaRecovery: vi.fn(),
  buildSipaRecoverCall: vi.fn(),
}))

// eslint-disable-next-line no-restricted-syntax -- ZKM-1682
vi.mock("../../src/core/services/deposits/sipa/recoverySignature", () => ({
  buildRecoverErc20Digest: mocks.buildRecoverErc20Digest,
  signSipaRecovery: mocks.signSipaRecovery,
}))
// eslint-disable-next-line no-restricted-syntax -- ZKM-1682
vi.mock("@obsidion/sdk", async () => ({
  REGISTERED_REQUEST_LIFETIME_S: 7_200n,
  RELAY_EXPIRY_MARGIN_MS: 600_000,
  isNativeEth: (
    await vi.importActual<typeof import("@obsidion/sdk")>(
      "../../../sdk/src/services/sipa/nativeEth",
    )
  ).isNativeEth,
  buildSipaRecoverCall: mocks.buildSipaRecoverCall,
  deriveRecoveryAddress: mocks.deriveRecoveryAddress,
  deriveRecoveryPrivateKey: mocks.deriveRecoveryPrivateKey,
}))
// eslint-disable-next-line no-restricted-syntax -- ZKM-1682
vi.mock("@aztec-labs/aztec.js/fields", () => ({
  Fr: { fromHexString: (value: string) => ({ toString: () => value }) },
}))
// eslint-disable-next-line no-restricted-syntax -- ZKM-1682
vi.mock("@aztec-labs/foundation/eth-address", () => ({
  EthAddress: { fromString: (value: string) => ({ toString: () => value.toLowerCase() }) },
}))

import { BaseError, ExecutionRevertedError } from "viem"
import { runSipaRecovery } from "../../src/oxide/sipaRecovery"

const SIPA = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
const RECOVERY = "0xfd9df8ea9d7350063da52e60e7e1b6d78449786a"
const TARGET = "0x2e45a4e5d9100a4e8cb94f81257b5a1eba05a29b"
const TOKEN = "0x163a94b604dfcee8fac53ea6d24db032e8f5cd6b"
const HASH = `0x${"ab".repeat(32)}`

function makeDeps(overrides: Record<string, unknown> = {}) {
  const store = { apply: vi.fn(async () => undefined) }
  const deps = {
    record: {
      sipaAddress: SIPA,
      phase: "recoverable",
      messageSecret: `0x${"11".repeat(32)}`,
      recoveryAddress: RECOVERY,
      tokenAddress: undefined,
    },
    stealthKey: { scalar: 0x5eedn, publicKey: { x: 1n, y: 2n } },
    target: TARGET,
    tokens: [TOKEN],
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
  it("names the token it moved on the recovered record, with the display the caller pinned", async () => {
    const recordToken = "0x1111111111111111111111111111111111111111"
    const { deps, store } = makeDeps({
      record: {
        sipaAddress: SIPA,
        phase: "recoverable",
        messageSecret: `0x${"11".repeat(32)}`,
        recoveryAddress: RECOVERY,
        tokenAddress: recordToken,
        tokenSymbol: "DAI",
        tokenDecimals: 18,
      },
      tokens: [recordToken],
    })
    await runSipaRecovery(deps)
    expect(store.apply).toHaveBeenLastCalledWith(SIPA, {
      type: "recoverySent",
      txHash: HASH,
      confirmed: true,
      token: { tokenAddress: recordToken, tokenSymbol: "DAI", tokenDecimals: 18 },
    })
  })

  it("stamps the submitted hash on the record before waiting for its receipt", async () => {
    const { deps, store } = makeDeps({
      waitForReceipt: vi.fn(() => new Promise<boolean>(() => {})),
    })
    const pending = runSipaRecovery(deps)
    await vi.waitFor(() => expect(store.apply).toHaveBeenCalled())
    expect(store.apply).toHaveBeenCalledWith(SIPA, { type: "recoverySent", txHash: HASH })
    expect(store.apply).toHaveBeenCalledTimes(1)
    void pending
  })

  it("fails closed before signing when the derived recovery address mismatches", async () => {
    mocks.deriveRecoveryAddress.mockReturnValue({
      toString: () => "0x9999999999999999999999999999999999999999",
    })
    const { deps, store, send } = makeDeps()
    await expect(runSipaRecovery(deps)).rejects.toMatchObject({ code: "recovery.keysMismatch" })
    expect(send).not.toHaveBeenCalled()
    expect(store.apply).not.toHaveBeenCalled()
  })

  it("does not mark recovered when the transaction reverts", async () => {
    const { deps, store } = makeDeps({ waitForReceipt: vi.fn(async () => false) })
    await expect(runSipaRecovery(deps)).rejects.toMatchObject({ code: "tx.failed" })
    expect(store.apply).not.toHaveBeenCalledWith(SIPA, expect.objectContaining({ confirmed: true }))
  })

  it("signs each token with its own nonce and recovers them in one transaction", async () => {
    const other = "0x1111111111111111111111111111111111111111"
    let n = 0
    const { deps, store, send } = makeDeps({
      tokens: [TOKEN, other],
      makeNonce: () => new Uint8Array(32).fill(++n),
    })
    await runSipaRecovery(deps)
    expect(mocks.signSipaRecovery).toHaveBeenCalledTimes(2)
    expect(mocks.buildSipaRecoverCall).toHaveBeenCalledWith(
      expect.objectContaining({
        recoveries: [
          expect.objectContaining({ token: TOKEN, nonce: `0x${"01".repeat(32)}` }),
          expect.objectContaining({ token: other, nonce: `0x${"02".repeat(32)}` }),
        ],
      }),
    )
    expect(send).toHaveBeenCalledTimes(1)
    expect(store.apply).toHaveBeenLastCalledWith(
      SIPA,
      expect.objectContaining({ token: expect.objectContaining({ tokenAddress: TOKEN }) }),
    )
  })

  it("recovers ETH once, by the zero address, when the tokens name it by the route's marker too", async () => {
    const marker = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE"
    const zero = "0x0000000000000000000000000000000000000000"
    const { deps } = makeDeps({ tokens: [marker, TOKEN, zero] })
    await runSipaRecovery(deps)
    const [{ recoveries }] = mocks.buildSipaRecoverCall.mock.calls[0] as [
      { recoveries: { token: string }[] },
    ]
    expect(recoveries.map((r) => r.token)).toEqual([zero, TOKEN])
  })

  it("names a recovery the node refuses as reverting, and stamps nothing", async () => {
    const revert = new BaseError("gas estimate failed", {
      cause: new ExecutionRevertedError({ message: "Multicall3: call failed" }),
    })
    const { deps, store } = makeDeps({ sendTransaction: vi.fn(async () => Promise.reject(revert)) })
    await expect(runSipaRecovery(deps)).rejects.toMatchObject({ code: "recovery.rejected" })
    expect(store.apply).not.toHaveBeenCalled()
  })

  it("submits nothing when a later token's signature fails", async () => {
    mocks.signSipaRecovery
      .mockReturnValueOnce(`0x${"cd".repeat(65)}`)
      .mockImplementationOnce(() => {
        throw new Error("signature refused")
      })
    const { deps, store, send } = makeDeps({ tokens: [TOKEN, SIPA] })
    // eslint-disable-next-line no-restricted-syntax -- ZKM-1682
    await expect(runSipaRecovery(deps)).rejects.toThrow(/signature refused/)
    expect(send).not.toHaveBeenCalled()
    expect(store.apply).not.toHaveBeenCalled()
  })

  it("fails closed on an undeployed SIPA no candidate predicts, without submitting", async () => {
    const { deps, store, send } = makeDeps({
      deployment: {
        readDeployed: vi.fn(async () => false),
        candidates: [{ sipaFactory: TARGET, args: { resweepable: true } }],
        predict: vi.fn(async () => "0x9999999999999999999999999999999999999999"),
      },
    })
    await expect(runSipaRecovery(deps)).rejects.toMatchObject({ code: "recovery.deployUnknown" })
    expect(send).not.toHaveBeenCalled()
    expect(store.apply).not.toHaveBeenCalled()
  })
})
