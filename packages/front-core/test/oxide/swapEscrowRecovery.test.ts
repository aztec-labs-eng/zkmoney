import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  buildSwapEscrowRecoverErc20Digest: vi.fn(),
  signSipaRecovery: vi.fn(),
  buildSwapEscrowExecuteCall: vi.fn(),
  buildSwapEscrowRecoverCall: vi.fn(),
  deriveSwapEscrowRecoveryKey: vi.fn(),
}))

vi.mock("../../src/core/services/deposits/sipa/recoverySignature", () => ({
  buildSwapEscrowRecoverErc20Digest: mocks.buildSwapEscrowRecoverErc20Digest,
  signSipaRecovery: mocks.signSipaRecovery,
}))
vi.mock("@obsidion/sdk", () => ({
  buildSwapEscrowExecuteCall: mocks.buildSwapEscrowExecuteCall,
  buildSwapEscrowRecoverCall: mocks.buildSwapEscrowRecoverCall,
  swapRouteForOutput: (output: string) => ({ USDC: 0, USDT: 1, ETH: 2 }[output]),
}))
vi.mock("../../src/oxide/oxideAccountKeys", () => ({
  deriveSwapEscrowRecoveryKey: mocks.deriveSwapEscrowRecoveryKey,
}))
vi.mock("@aztec/foundation/eth-address", () => ({
  EthAddress: { fromString: (value: string) => ({ toString: () => value.toLowerCase() }) },
}))

import { runSwapEscrowExecute, runSwapEscrowRecovery } from "../../src/oxide/swapEscrowRecovery"

const ESCROW = "0xe5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5"
const FACTORY = "0xfafafafafafafafafafafafafafafafafafafafa"
const RECOVERY = "0x5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a"
const RECIPIENT = "0xb0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0"
const TARGET = "0x2e45a4e5d9100a4e8cb94f81257b5a1eba05a29b"
const DAI = "0x163a94b604dfcee8fac53ea6d24db032e8f5cd6b"
const NONCE = `0x${"77".repeat(32)}`
const L2TX = `0x${"11".repeat(32)}`
const HASH = `0x${"ab".repeat(32)}`
const NOW_MS = 1_800_000_000_000
const DEADLINE = 1_800_003_600n

function makeDeps(overrides: Record<string, unknown> = {}) {
  const store = { patch: vi.fn(async () => undefined) }
  const reader = {
    daiBalance: vi.fn(async () => 95n * 10n ** 18n),
    isDeployed: vi.fn(async () => false),
  }
  const channel = {
    sendTransaction: vi.fn(async () => HASH),
    waitForReceipt: vi.fn(async () => true),
  }
  const deps = {
    record: {
      localId: "w1",
      l2TxHash: L2TX,
      phase: "recoverable",
      reorgEpoch: 2,
      recipient: RECIPIENT,
      swapOutput: "USDC",
      swapEscrow: ESCROW,
      swapEscrowFactory: FACTORY,
      swapNonce: NONCE,
      swapRecoveryAddress: RECOVERY,
      swapRelayerTip: "5000000000000000000",
    },
    channel,
    reader,
    store,
    masterSecret: { toString: () => `0x${"11".repeat(32)}` },
    target: TARGET,
    dai: DAI,
    chainId: 11155111,
    makeNonce: () => new Uint8Array(32).fill(7),
    now: () => NOW_MS,
    ...overrides,
  }
  return { deps: deps as never, store, reader, channel }
}

const ARGS = {
  route: 0,
  recipient: RECIPIENT,
  recoveryAddress: RECOVERY,
  relayerTip: 5000000000000000000n,
  nonce: NONCE,
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset()
  mocks.deriveSwapEscrowRecoveryKey.mockReturnValue({ scalar: 0xfeedn, address: RECOVERY })
  mocks.buildSwapEscrowRecoverErc20Digest.mockReturnValue(Buffer.alloc(32, 1))
  mocks.signSipaRecovery.mockReturnValue(`0x${"cd".repeat(65)}`)
  mocks.buildSwapEscrowExecuteCall.mockReturnValue({ to: FACTORY, data: "0xdeadbeef" })
  mocks.buildSwapEscrowRecoverCall.mockReturnValue({ to: ESCROW, data: "0xfeedface" })
})

describe("runSwapEscrowExecute", () => {
  it("submits factory.deployAndExecute for the record's args and settles the record done", async () => {
    const { deps, store, channel } = makeDeps()
    await expect(runSwapEscrowExecute(deps)).resolves.toBe(HASH)
    expect(mocks.buildSwapEscrowExecuteCall).toHaveBeenCalledWith(FACTORY, ARGS)
    expect(channel.sendTransaction).toHaveBeenCalledWith(FACTORY, "0xdeadbeef")
    expect(store.patch).toHaveBeenCalledWith(L2TX, {
      phase: "done",
      swapExecuteTxHash: HASH,
      reorgEpoch: 2,
    })
  })

  it("refuses an emptied escrow before any wallet prompt", async () => {
    const { deps, channel, reader } = makeDeps()
    reader.daiBalance.mockResolvedValue(0n)
    await expect(runSwapEscrowExecute(deps)).rejects.toThrow(/already completed/)
    expect(channel.sendTransaction).not.toHaveBeenCalled()
  })

  it("refuses a record that cannot rebuild its args", async () => {
    const { deps: base } = makeDeps()
    const record = { ...(base as { record: object }).record, swapRecoveryAddress: undefined }
    const { deps, channel } = makeDeps({ record })
    await expect(runSwapEscrowExecute(deps)).rejects.toThrow(/weren't stored/)
    expect(channel.sendTransaction).not.toHaveBeenCalled()
  })

  it("leaves the record alone when the transaction reverts", async () => {
    const { deps, store, channel } = makeDeps()
    channel.waitForReceipt.mockResolvedValue(false)
    await expect(runSwapEscrowExecute(deps)).rejects.toThrow(/reverted/)
    expect(store.patch).not.toHaveBeenCalled()
  })
})

describe("runSwapEscrowRecovery", () => {
  it("derives, checks, signs the escrow digest, submits, and flips the record to recovered", async () => {
    const { deps, store, channel, reader } = makeDeps()
    await expect(runSwapEscrowRecovery(deps)).resolves.toBe(HASH)

    expect(mocks.deriveSwapEscrowRecoveryKey).toHaveBeenCalledWith(
      expect.objectContaining({ toString: expect.any(Function) }),
      NONCE,
    )
    expect(mocks.buildSwapEscrowRecoverErc20Digest).toHaveBeenCalledWith(
      expect.objectContaining({
        escrow: expect.objectContaining({ toString: expect.any(Function) }),
        chainId: 11155111n,
        nonce: Buffer.alloc(32, 7),
        deadline: DEADLINE,
      }),
    )
    expect(mocks.signSipaRecovery).toHaveBeenCalledWith(expect.any(Buffer), 0xfeedn)
    expect(reader.isDeployed).toHaveBeenCalledWith(ESCROW)
    expect(mocks.buildSwapEscrowRecoverCall).toHaveBeenCalledWith({
      deployed: false,
      factory: FACTORY,
      escrow: ESCROW,
      args: ARGS,
      signature: `0x${"cd".repeat(65)}`,
      target: TARGET,
      token: DAI,
      nonce: `0x${"07".repeat(32)}`,
      deadline: DEADLINE,
    })
    expect(channel.sendTransaction).toHaveBeenCalledWith(ESCROW, "0xfeedface")
    expect(store.patch.mock.calls).toEqual([
      [L2TX, { phase: "recoverable", recoveryTxHash: HASH, recoveryTarget: TARGET, reorgEpoch: 2 }],
      [L2TX, { phase: "recovered", recoveryTxHash: HASH, recoveryTarget: TARGET, reorgEpoch: 2 }],
    ])
  })

  it("passes the escrow's deployed state through, so a clone with code is recovered directly", async () => {
    const { deps, reader } = makeDeps()
    reader.isDeployed.mockResolvedValue(true)
    await runSwapEscrowRecovery(deps)
    expect(mocks.buildSwapEscrowRecoverCall).toHaveBeenCalledWith(
      expect.objectContaining({ deployed: true }),
    )
  })

  it("fails closed when the derived key does not match the committed recovery address", async () => {
    const { deps, channel } = makeDeps()
    mocks.deriveSwapEscrowRecoveryKey.mockReturnValue({ scalar: 1n, address: TARGET })
    await expect(runSwapEscrowRecovery(deps)).rejects.toThrow(/does not match/)
    expect(channel.sendTransaction).not.toHaveBeenCalled()
  })

  it("refuses an emptied escrow before any wallet prompt", async () => {
    const { deps, channel, reader } = makeDeps()
    reader.daiBalance.mockResolvedValue(0n)
    await expect(runSwapEscrowRecovery(deps)).rejects.toThrow(/already completed/)
    expect(channel.sendTransaction).not.toHaveBeenCalled()
  })

  it("keeps the phase when the transaction reverts, with the sent tx on the record", async () => {
    const { deps, store, channel } = makeDeps()
    channel.waitForReceipt.mockResolvedValue(false)
    await expect(runSwapEscrowRecovery(deps)).rejects.toThrow(/reverted/)
    expect(store.patch.mock.calls).toEqual([
      [L2TX, { phase: "recoverable", recoveryTxHash: HASH, recoveryTarget: TARGET, reorgEpoch: 2 }],
    ])
  })
})
