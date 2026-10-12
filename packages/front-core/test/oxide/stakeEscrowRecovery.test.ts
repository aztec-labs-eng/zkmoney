import { describe, expect, it, vi } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { EthAddress } from "@aztec/foundation/eth-address"
import { escrowERC20RecoveryDigest } from "@oxide/l1-contracts/escrow.js"
import { deriveRecoveryCommitment } from "@oxide/oxide-lib/sipa_recovery.js"

const mocks = vi.hoisted(() => ({
  buildStakeEscrowRunCall: vi.fn(() => ({
    to: "0xfafafafafafafafafafafafafafafafafafafafa",
    data: "0x01",
  })),
  buildStakeEscrowRecoverCall: vi.fn(() => ({
    to: "0x00000000000000000000000000000000000ca11a",
    data: "0x02",
  })),
}))
vi.mock("@obsidion/sdk", () => ({
  ...mocks,
  swapRouteForOutput: () => undefined,
}))

import { runStakeEscrowExecute, runStakeEscrowRecovery } from "../../src/oxide/stakeEscrowRecovery"
import { canRecoverSwap } from "../../src/core/services/bridge/WithdrawalTrackingService"
import type { WithdrawalRecord } from "../../src/core/services/bridge/types"

const ESCROW = "0xe5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5"
const FACTORY = "0xfafafafafafafafafafafafafafafafafafafafa"
const RECOVERY = {
  account: "0x5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a",
  salt: new Fr(0x5a17n),
} as const
const COMMITMENT = deriveRecoveryCommitment(
  RECOVERY.salt,
  EthAddress.fromString(RECOVERY.account),
).toString()
const TARGET = "0x2e45a4e5d9100a4e8cb94f81257b5a1eba05a29b"
const DAI = "0x163a94b604dfcee8fac53ea6d24db032e8f5cd6b"
const HASH = `0x${"ab".repeat(32)}`
const CHAIN_NOW = 1_800_000_000n

const stakeRecord = (recoveryCommitment = COMMITMENT) =>
  ({
    localId: "w1",
    l2TxHash: `0x${"11".repeat(32)}`,
    phase: "recoverable",
    reorgEpoch: 1,
    recipient: "0x0000000000000000000000000000000000057a4e",
    stakeMove: {
      factory: FACTORY,
      escrow: ESCROW,
      receiver: "0x0000000000000000000000000000000000057a4e",
      minShares: "100",
      recoveryCommitment,
      relayerTip: "4",
      nonce: `0x${"77".repeat(32)}`,
    },
  } as unknown as WithdrawalRecord)

function makeDeps(record = stakeRecord()) {
  return {
    record,
    channel: { sendTransaction: vi.fn(async () => HASH), waitForReceipt: vi.fn(async () => true) },
    reader: {
      daiBalance: vi.fn(async () => 95n * 10n ** 18n),
      isDeployed: vi.fn(async () => false),
    },
    store: { patch: vi.fn(async () => undefined) },
    recovery: RECOVERY,
    signAccount: vi.fn(async () => `0x${"cd".repeat(65)}` as `0x${string}`),
    target: TARGET,
    dai: DAI,
    chainId: 11155111,
    makeNonce: () => new Uint8Array(32).fill(7),
    chainNow: async () => CHAIN_NOW,
  }
}

describe("stake escrow exits", () => {
  it("offers recovery for a stake parked recoverable", () => {
    expect(canRecoverSwap(stakeRecord())).toBe(true)
    expect(canRecoverSwap({ ...stakeRecord(), phase: "swapping" } as WithdrawalRecord)).toBe(false)
  })

  it("runs the escrow through the factory and marks the stake done", async () => {
    const deps = makeDeps()
    await expect(runStakeEscrowExecute(deps as never)).resolves.toBe(HASH)
    expect(mocks.buildStakeEscrowRunCall).toHaveBeenCalledWith(
      FACTORY,
      expect.objectContaining({ minOut: 100n, relayerTip: 4n }),
    )
    expect(deps.store.patch).toHaveBeenCalledWith(
      `0x${"11".repeat(32)}`,
      expect.objectContaining({ phase: "done", swapExecuteTxHash: HASH }),
    )
  })

  it("signs the recovery digest with the committed account and marks the stake recovered", async () => {
    const deps = makeDeps()
    await expect(runStakeEscrowRecovery(deps as never)).resolves.toBe(HASH)
    const nonce = `0x${"07".repeat(32)}`
    expect(deps.signAccount).toHaveBeenCalledWith(
      RECOVERY.account,
      escrowERC20RecoveryDigest(ESCROW, 11155111n, TARGET, DAI, nonce, CHAIN_NOW + 3600n),
    )
    expect(mocks.buildStakeEscrowRecoverCall).toHaveBeenCalledWith(
      expect.objectContaining({
        deployed: false,
        escrow: ESCROW,
        factory: FACTORY,
        target: TARGET,
      }),
    )
    expect(deps.store.patch).toHaveBeenCalledWith(
      `0x${"11".repeat(32)}`,
      expect.objectContaining({ phase: "recovered", recoveryTarget: TARGET }),
    )
  })

  it("refuses an escrow this wallet's account cannot open", async () => {
    const deps = makeDeps(stakeRecord(`0x${"01".repeat(32)}`))
    await expect(runStakeEscrowRecovery(deps as never)).rejects.toThrow(/recovery account/)
  })

  it("refuses to recover a stake that already ran", async () => {
    const deps = makeDeps()
    deps.reader.daiBalance.mockResolvedValue(0n)
    await expect(runStakeEscrowRecovery(deps as never)).rejects.toThrow(/already run/)
  })
})
