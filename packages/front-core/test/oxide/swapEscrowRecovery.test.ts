import { memoryBackend } from "../../src/engine/store/memoryBackend"
import { openDatabase } from "../../src/engine/store/database"
import { describe, expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { escrowERC20RecoveryDigest } from "@obsidion/l1-contracts/escrow.js"
import {
  encodeRecoveryEscrowRecover,
  recoveryEscrowDigest,
} from "@obsidion/l1-contracts/recovery_escrow.js"
import { SwapEscrowAbi } from "@obsidion/l1-contracts/swap_on_withdraw.js"
import { deriveRecoveryCommitment } from "@obsidion/l1-contracts/sipa_recovery_commitment.js"
import {
  acrossBridgeEscrowArgs,
  bridgeRefundEscrowAddress,
  encodeAcrossBridgeEscrowDeploy,
  encodeSwapEscrowExecute,
  predictAcrossBridgeEscrowAddressLocally,
  predictSwapEscrow,
} from "@obsidion/sdk"
import { decodeFunctionData, multicall3Abi, type Address, type Hex } from "viem"
import { runSwapEscrowExecute, runSwapEscrowRecovery } from "../../src/oxide/swapEscrowRecovery"
import { createWithdrawals } from "../../src/engine/withdrawals/withdrawals"
import type { WithdrawalRecord } from "../../src/core/services/bridge/types"
import type { OnNetwork } from "../../src/types/networkStamp"

const FACTORY = "0xfafafafafafafafafafafafafafafafafafafafa"
const RECOVERY = {
  account: "0x5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a",
  salt: new Fr(0x5a17n),
} as const
const COMMITMENT = deriveRecoveryCommitment(
  RECOVERY.salt,
  EthAddress.fromString(RECOVERY.account),
).toString()
const SIGNATURE = `0x${"cd".repeat(65)}`
const RECIPIENT = "0xb0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0"
const TARGET = "0x2e45a4e5d9100a4e8cb94f81257b5a1eba05a29b"
const DAI = "0x163a94b604dfcee8fac53ea6d24db032e8f5cd6b"
const NONCE = `0x${"77".repeat(32)}`
const L2TX = `0x${"11".repeat(32)}`
const HASH = `0x${"ab".repeat(32)}`
const CHAIN_NOW = 1_800_000_000n
const DEADLINE = 1_800_003_600n
const RECOVERY_NONCE = `0x${"07".repeat(32)}` as const

const ARGS = {
  route: 0,
  recipient: RECIPIENT,
  recoveryCommitment: COMMITMENT as Hex,
  relayerTip: 5000000000000000000n,
  nonce: NONCE as Hex,
}
const COMMITTED = { layout: "legacy", args: ARGS } as const
const ESCROW = predictSwapEscrow(FACTORY, COMMITTED)

/** A bridge-out to USDC on Base, refunded by Across after its escrow ran. */
const ACROSS_ARGS = acrossBridgeEscrowArgs("USDC", 8453, {
  recipient: RECIPIENT,
  acrossFee: 250_000n,
  recoveryCommitment: COMMITMENT as Hex,
  relayerTip: 2n * 10n ** 18n,
  nonce: NONCE as Hex,
})!
const BRIDGE_ESCROW = predictAcrossBridgeEscrowAddressLocally(FACTORY, ACROSS_ARGS)
const REFUNDED_BRIDGE = {
  localId: "w1",
  l2TxHash: L2TX,
  phase: "recoverable",
  reorgEpoch: 2,
  recipient: RECIPIENT,
  swapOutput: "USDC",
  swapEscrow: BRIDGE_ESCROW,
  swapEscrowFactory: FACTORY,
  swapExecuteTxHash: HASH,
  bridgeOut: {
    provider: "across" as const,
    chainId: 8453,
    chainName: "Base",
    minReceived: "98000000",
    acrossFee: "250000",
    nonce: NONCE,
    recoveryCommitment: COMMITMENT,
    relayerTip: "2000000000000000000",
  },
}

/** A bridge-out the executor released, refunded by Across to its recovery escrow. */
const REFUND_ESCROW = { factory: FACTORY, recoveryCommitment: COMMITMENT as Hex } as const
const REFUND_TO = bridgeRefundEscrowAddress(REFUND_ESCROW)
const REFUNDED_EXECUTOR_BRIDGE = {
  localId: "w1",
  l2TxHash: L2TX,
  phase: "recoverable",
  reorgEpoch: 2,
  recipient: RECIPIENT,
  swapOutput: "USDC",
  bridgeOut: {
    provider: "across" as const,
    chainId: 8453,
    chainName: "Base",
    minReceived: "98000000",
    acrossFee: "250000",
    nonce: NONCE,
    relayerTip: "2000000000000000000",
    executor: `0x${"e0".repeat(20)}`,
    refundTo: REFUND_TO,
    refundEscrow: REFUND_ESCROW,
    refunded: true,
  },
}

const MULTICALL3 = "0xcA11bde05977b3631167028862bE2a173976CA11"

/** The release tx, which logged the portal's `WithdrawalOrRefund` at `RELEASED_IN`. */
const RELEASE_TX = `0x${"7e".repeat(32)}` as Hex
const WID = `0x${"ab".repeat(32)}` as Hex

/** Where the record's release logged, and logs before and after it. */
const RELEASED_IN = { blockNumber: "200", logIndex: 4 }
const log = (byte: string, blockNumber: bigint) => ({
  txHash: `0x${byte.repeat(32)}` as Hex,
  blockNumber,
  logIndex: 0,
})
/** The run and the recovery the sent tx logs, in block 210. */
const SENT = log("ab", 210n)
const RECOVERED = {
  ...SENT,
  target: TARGET as Address,
  token: DAI as Address,
  amount: 95n * 10n ** 18n,
}
/** A relayer's run after the release, ahead of the sent tx. */
const RELAYER_RUN = log("e2", 205n)

const lower = (values: readonly unknown[]) =>
  values.map((v) => (typeof v === "string" ? v.toLowerCase() : v))

/**
 * The `recoverERC20` a sent call makes, on the escrow or after its deploy in a Multicall3;
 * addresses lowercased.
 */
function recoveryOf(to: string, data: Hex) {
  if (to !== MULTICALL3) {
    const { args } = decodeFunctionData({ abi: SwapEscrowAbi, data })
    return { escrow: to.toLowerCase(), args: lower(args) }
  }
  const [calls] = decodeFunctionData({ abi: multicall3Abi, data }).args as readonly [
    readonly { target: Address; callData: Hex }[],
  ]
  const recover = decodeFunctionData({ abi: SwapEscrowAbi, data: calls[1]!.callData })
  return {
    deploy: calls[0]!.target.toLowerCase(),
    escrow: calls[1]!.target.toLowerCase(),
    args: lower(recover.args),
  }
}

async function makeDeps(overrides: Record<string, unknown> = {}) {
  const store = createWithdrawals({ db: openDatabase(memoryBackend()), now: () => Date.now() })
  const reader = {
    tokenBalance: vi.fn(async () => 95n * 10n ** 18n),
    isDeployed: vi.fn(async () => false),
    executedLog: vi.fn(async (): Promise<typeof SENT | undefined> => undefined),
    logsIn: vi.fn(
      async (): Promise<{ executed?: typeof SENT; recovered?: typeof RECOVERED }> => ({
        executed: SENT,
        recovered: RECOVERED,
      }),
    ),
  }
  const channel = {
    sendTransaction: vi.fn(async () => HASH),
    waitForReceipt: vi.fn(async () => true),
  }
  const signAccount = vi.fn(async () => SIGNATURE)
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
      swapRecoveryCommitment: COMMITMENT,
      swapRelayerTip: "5000000000000000000",
      releasedIn: RELEASED_IN,
    },
    channel,
    reader,
    store,
    recovery: RECOVERY,
    signAccount,
    target: TARGET,
    dai: DAI,
    chainId: 11155111,
    makeNonce: () => new Uint8Array(32).fill(7),
    chainNow: async () => CHAIN_NOW,
    ...overrides,
  }
  const seeded = { amount: "95", tokenSymbol: "DAI", tokenDecimals: 18, startTime: 1 }
  await store.create({
    ...seeded,
    ...deps.record,
    networkId: "0xnet",
  } as OnNetwork<WithdrawalRecord>)
  return { deps: deps as never, store, reader, channel, signAccount }
}

describe("runSwapEscrowExecute", () => {
  it("submits factory.deployAndExecute for the record's args and settles the record done", async () => {
    const { deps, store, channel } = await makeDeps()
    await expect(runSwapEscrowExecute(deps)).resolves.toBe(HASH)
    expect(channel.sendTransaction).toHaveBeenCalledWith(
      FACTORY,
      encodeSwapEscrowExecute(COMMITTED),
    )
    expect(await store.get(L2TX)).toMatchObject({
      phase: "done",
      swapExecuteTxHash: HASH,
      reorgEpoch: 2,
    })
  })

  it("runs a bridge-out's escrow and leaves it bridging until its fill", async () => {
    const { swapExecuteTxHash: _, ...record } = { ...REFUNDED_BRIDGE, phase: "swapping" }
    const { deps, store, channel } = await makeDeps({ record })
    await runSwapEscrowExecute(deps)
    expect(channel.sendTransaction).toHaveBeenCalledWith(
      FACTORY,
      encodeAcrossBridgeEscrowDeploy(ACROSS_ARGS),
    )
    expect(await store.get(L2TX)).toMatchObject({ phase: "bridging", swapExecuteTxHash: HASH })
  })

  it("refuses an emptied escrow before any wallet prompt", async () => {
    const { deps, channel, reader } = await makeDeps()
    reader.tokenBalance.mockResolvedValue(0n)
    // eslint-disable-next-line no-restricted-syntax -- ZKM-1984
    await expect(runSwapEscrowExecute(deps)).rejects.toThrow(/already completed/)
    expect(channel.sendTransaction).not.toHaveBeenCalled()
  })

  it("refuses an escrow that holds no more than its tip before any wallet prompt", async () => {
    const { deps, channel, reader } = await makeDeps()
    reader.tokenBalance.mockResolvedValue(ARGS.relayerTip)
    await expect(runSwapEscrowExecute(deps)).rejects.toMatchObject({ code: "withdraw.escrowRan" })
    expect(channel.sendTransaction).not.toHaveBeenCalled()
  })

  it("refuses an escrow that ran after the release before any wallet prompt", async () => {
    const { deps, channel, reader } = await makeDeps()
    reader.executedLog.mockResolvedValue(RELAYER_RUN)
    await expect(runSwapEscrowExecute(deps)).rejects.toMatchObject({ code: "withdraw.escrowRan" })
    expect(reader.executedLog).toHaveBeenCalledWith(FACTORY, ESCROW, {
      blockNumber: 200n,
      logIndex: 4,
    })
    expect(channel.sendTransaction).not.toHaveBeenCalled()
  })

  it("leaves the record to a run after the release that beat its own", async () => {
    const { deps: base } = await makeDeps()
    const record = { ...(base as { record: object }).record, phase: "swapping" }
    const { deps, store, reader } = await makeDeps({ record })
    reader.executedLog.mockResolvedValueOnce(undefined).mockResolvedValue(RELAYER_RUN)
    await expect(runSwapEscrowExecute(deps)).rejects.toMatchObject({ code: "withdraw.escrowRan" })
    const kept = await store.get(L2TX)
    expect(kept?.phase).toBe("swapping")
    expect(kept?.swapExecuteTxHash).toBeUndefined()
  })

  it("without the release's place, refuses after any run in the window", async () => {
    const { deps: base } = await makeDeps()
    const { releasedIn: _, ...record } = (base as { record: Record<string, unknown> }).record
    const { deps, channel, reader } = await makeDeps({ record })
    reader.executedLog.mockResolvedValue(RELAYER_RUN)
    await expect(runSwapEscrowExecute(deps)).rejects.toMatchObject({ code: "withdraw.escrowRan" })
    expect(reader.executedLog).toHaveBeenCalledWith(FACTORY, ESCROW, undefined)
    expect(channel.sendTransaction).not.toHaveBeenCalled()
  })

  it("writes nothing when its transaction logged no run", async () => {
    const { deps: base } = await makeDeps()
    const record = { ...(base as { record: object }).record, phase: "swapping" }
    const { deps, store, reader } = await makeDeps({ record })
    reader.logsIn.mockResolvedValue({})
    await expect(runSwapEscrowExecute(deps)).rejects.toMatchObject({ code: "withdraw.escrowRan" })
    expect(reader.logsIn).toHaveBeenCalledWith(HASH, FACTORY, ESCROW)
    const kept = await store.get(L2TX)
    expect(kept?.phase).toBe("swapping")
    expect(kept?.swapExecuteTxHash).toBeUndefined()
  })

  it("refuses a record that cannot rebuild its args", async () => {
    const { deps: base } = await makeDeps()
    const record = { ...(base as { record: object }).record, swapRecoveryCommitment: undefined }
    const { deps, channel } = await makeDeps({ record })
    await expect(runSwapEscrowExecute(deps)).rejects.toMatchObject({
      code: "withdraw.escrowUnstored",
    })
    expect(channel.sendTransaction).not.toHaveBeenCalled()
  })

  it("leaves the record alone when the transaction reverts", async () => {
    const { deps, store, channel } = await makeDeps()
    channel.waitForReceipt.mockResolvedValue(false)
    await expect(runSwapEscrowExecute(deps)).rejects.toMatchObject({ code: "tx.failed" })
    expect((await store.get(L2TX))?.phase).toBe("recoverable")
  })
})

describe("runSwapEscrowRecovery", () => {
  it("signs the escrow's recovery digest as the recovery account, deploys and recovers, and flips the record to recovered", async () => {
    const { deps, store, channel, signAccount } = await makeDeps()
    await expect(runSwapEscrowRecovery(deps)).resolves.toEqual(RECOVERED)

    expect(signAccount).toHaveBeenCalledWith(
      RECOVERY.account,
      escrowERC20RecoveryDigest(ESCROW, 11155111n, TARGET, DAI, RECOVERY_NONCE, DEADLINE),
    )
    const [to, data] = channel.sendTransaction.mock.calls[0] as unknown as [string, Hex]
    const sent = recoveryOf(to, data)
    expect(sent).toMatchObject({ deploy: FACTORY, escrow: ESCROW.toLowerCase() })
    expect(sent.args.slice(2)).toEqual([SIGNATURE, TARGET, DAI, RECOVERY_NONCE, DEADLINE])
    expect(await store.get(L2TX)).toMatchObject({
      phase: "recovered",
      recoveryTxHash: HASH,
      recoveryTarget: TARGET,
      reorgEpoch: 2,
    })
  })

  it("recovers a refunded bridge-out's input token from its deployed escrow, after its run", async () => {
    const { deps, store, channel, reader, signAccount } = await makeDeps({
      record: REFUNDED_BRIDGE,
    })
    reader.isDeployed.mockResolvedValue(true)
    reader.executedLog.mockResolvedValue(RELAYER_RUN)
    await expect(runSwapEscrowRecovery(deps)).resolves.toMatchObject({ txHash: HASH })

    const usdc = ACROSS_ARGS.acrossInputToken
    expect(reader.tokenBalance).toHaveBeenCalledWith(usdc, BRIDGE_ESCROW)
    expect(signAccount).toHaveBeenCalledWith(
      RECOVERY.account,
      escrowERC20RecoveryDigest(BRIDGE_ESCROW, 11155111n, TARGET, usdc, RECOVERY_NONCE, DEADLINE),
    )
    const [to, data] = channel.sendTransaction.mock.calls[0] as unknown as [string, Hex]
    expect(recoveryOf(to, data)).toEqual({
      escrow: BRIDGE_ESCROW.toLowerCase(),
      args: lower([
        RECOVERY.salt.toString(),
        RECOVERY.account,
        SIGNATURE,
        TARGET,
        usdc,
        RECOVERY_NONCE,
        DEADLINE,
      ]),
    })
    expect((await store.get(L2TX))?.phase).toBe("recovered")
  })

  it("recovers an executor bridge-out's refund through its recovery escrow's factory", async () => {
    const { deps, store, channel, reader, signAccount } = await makeDeps({
      record: REFUNDED_EXECUTOR_BRIDGE,
    })
    const token = ACROSS_ARGS.acrossInputToken
    await expect(runSwapEscrowRecovery(deps)).resolves.toEqual(RECOVERED)

    expect(reader.tokenBalance).toHaveBeenCalledWith(token, REFUND_TO)
    expect(signAccount).toHaveBeenCalledWith(
      RECOVERY.account,
      recoveryEscrowDigest({
        escrow: REFUND_TO,
        chainId: 11155111n,
        target: TARGET,
        token,
        deadline: DEADLINE,
      }),
    )
    expect(channel.sendTransaction).toHaveBeenCalledWith(
      FACTORY,
      encodeRecoveryEscrowRecover({
        recoverySalt: RECOVERY.salt.toString(),
        account: RECOVERY.account,
        signature: SIGNATURE,
        target: TARGET,
        token,
        deadline: DEADLINE,
      }),
    )
    expect(await store.get(L2TX)).toMatchObject({
      phase: "recovered",
      recoveryTxHash: HASH,
      recoveryTarget: TARGET,
    })
  })

  const WRONG_ACCOUNT = { ...RECOVERY, account: TARGET }
  const WRONG_SALT = { ...RECOVERY, salt: new Fr(0x5a18n) }
  it.each([
    ["account", { recovery: WRONG_ACCOUNT }],
    ["salt", { recovery: WRONG_SALT }],
    ["account for a refund", { recovery: WRONG_ACCOUNT, record: REFUNDED_EXECUTOR_BRIDGE }],
  ])("fails closed on a wrong %s that does not open the committed recovery", async (_, given) => {
    const { deps, channel, reader, signAccount } = await makeDeps(given)
    await expect(runSwapEscrowRecovery(deps)).rejects.toMatchObject({
      code: "escrow.recoveryAccountMismatch",
      data: { owner: "withdrawal" },
    })
    expect(reader.tokenBalance).not.toHaveBeenCalled()
    expect(signAccount).not.toHaveBeenCalled()
    expect(channel.sendTransaction).not.toHaveBeenCalled()
  })

  it("surfaces a signer refusal without submitting", async () => {
    const { deps, store, channel, signAccount } = await makeDeps()
    signAccount.mockRejectedValue(
      new Error("Finish setting up your account's passkey, then try again"),
    )
    await expect(runSwapEscrowRecovery(deps)).rejects.toThrow(/passkey/)
    expect(channel.sendTransaction).not.toHaveBeenCalled()
    expect((await store.get(L2TX))?.phase).toBe("recoverable")
  })

  it("refuses an emptied escrow before any wallet prompt", async () => {
    const { deps, channel, reader, signAccount } = await makeDeps()
    reader.tokenBalance.mockResolvedValue(0n)
    // eslint-disable-next-line no-restricted-syntax -- ZKM-1984
    await expect(runSwapEscrowRecovery(deps)).rejects.toThrow(/already completed/)
    expect(signAccount).not.toHaveBeenCalled()
    expect(channel.sendTransaction).not.toHaveBeenCalled()
  })

  it("leaves the record alone when the transaction reverts", async () => {
    const { deps, store, channel } = await makeDeps()
    channel.waitForReceipt.mockResolvedValue(false)
    await expect(runSwapEscrowRecovery(deps)).rejects.toMatchObject({ code: "tx.failed" })
    expect((await store.get(L2TX))?.phase).toBe("recoverable")
  })

  it("refuses an escrow that ran after the release before any signature", async () => {
    const { deps, channel, reader, signAccount } = await makeDeps()
    reader.executedLog.mockResolvedValue(RELAYER_RUN)
    await expect(runSwapEscrowRecovery(deps)).rejects.toMatchObject({
      code: "withdraw.escrowRan",
    })
    expect(signAccount).not.toHaveBeenCalled()
    expect(channel.sendTransaction).not.toHaveBeenCalled()
  })

  it("reads where the release logged from its tx when the record does not keep it yet", async () => {
    // The relayer ran the escrow moments ago and the tracker has not passed since.
    const { deps: base } = await makeDeps()
    const { releasedIn: _, ...record } = (base as { record: Record<string, unknown> }).record
    const releaseIn = vi.fn(async () => ({ blockNumber: 200n, logIndex: 4 }))
    const { deps, channel, reader, signAccount } = await makeDeps({
      record: { ...record, l1TxHash: RELEASE_TX, withdrawalId: WID },
      finalization: { releaseIn },
    })
    reader.executedLog.mockResolvedValue(RELAYER_RUN)
    await expect(runSwapEscrowRecovery(deps)).rejects.toMatchObject({
      code: "withdraw.escrowRan",
    })
    expect(releaseIn).toHaveBeenCalledWith(RELEASE_TX, WID)
    expect(reader.executedLog).toHaveBeenCalledWith(FACTORY, ESCROW, {
      blockNumber: 200n,
      logIndex: 4,
    })
    expect(signAccount).not.toHaveBeenCalled()
    expect(channel.sendTransaction).not.toHaveBeenCalled()
  })

  it("leaves the record to a run that landed first, and resolves to what it recovered", async () => {
    const { deps, store, reader } = await makeDeps()
    const dust = { ...RECOVERED, amount: 1n }
    reader.executedLog.mockResolvedValueOnce(undefined).mockResolvedValue(RELAYER_RUN)
    reader.logsIn.mockResolvedValue({ recovered: dust })
    await expect(runSwapEscrowRecovery(deps)).resolves.toEqual(dust)
    const record = await store.get(L2TX)
    expect(record?.phase).toBe("recoverable")
    expect(record?.recoveryTxHash).toBeUndefined()
  })
})
