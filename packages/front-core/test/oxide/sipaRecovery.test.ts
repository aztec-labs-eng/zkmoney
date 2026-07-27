import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  deriveRecoveryAddress: vi.fn(),
  deriveRecoveryPrivateKey: vi.fn(),
  buildRecoverErc20Digest: vi.fn(),
  signSipaRecovery: vi.fn(),
  encodeRecoverErc20Call: vi.fn(),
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
  encodeRecoverErc20Call: mocks.encodeRecoverErc20Call,
}))
vi.mock("@aztec/aztec.js/fields", () => ({
  Fr: { fromHexString: (value: string) => ({ toString: () => value }) },
}))
vi.mock("@aztec/foundation/eth-address", () => ({
  EthAddress: { fromString: (value: string) => ({ toString: () => value.toLowerCase() }) },
}))

import { runSipaRecovery } from "../../src/oxide/sipaRecovery"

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
  mocks.encodeRecoverErc20Call.mockReturnValue({ to: SIPA, data: "0xdeadbeef" })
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
    expect(mocks.encodeRecoverErc20Call).toHaveBeenCalledWith(
      expect.objectContaining({
        sipa: SIPA,
        target: TARGET,
        token: TOKEN,
        nonce: `0x${"07".repeat(32)}`,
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
    expect(mocks.encodeRecoverErc20Call).toHaveBeenCalledWith(
      expect.objectContaining({ token: recordToken }),
    )
  })
})
