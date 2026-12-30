// A burn whose executor's terms do not read, or whose tx the node has not indexed, is reported
// unread, so a replay retries it.
import { describe, expect, it } from "vitest"
import { getAddress, hexToBytes, type Address } from "viem"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { TxHash } from "@aztec-labs/stdlib/tx"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { decodeFinalizationData } from "@oxide/oxide-lib/withdrawal_finalization_data.js"
import { encodePlainWithdrawalPayload } from "@obsidion/l1-contracts/plain_withdrawal_executor.js"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import {
  buildExecutorPayout,
  buildSwappedExecutorPayout,
} from "../../../src/oxide/withdrawal/executorPayout.js"
import { buildExecutorUnwrap } from "../../../src/oxide/withdrawal/executorUnwrap.js"
import { stablecoinUserPayload } from "../../../src/services/withdrawal/plainWithdrawal.js"
import { readRecoveredWithdrawals } from "../../../src/services/withdrawal/withdrawEventSource.js"
import { encodeWithdrawalMemo } from "../../../src/services/withdrawal/withdrawalMemo.js"
import type { WithdrawalExecutor } from "../../../src/oxide/withdrawal/withdrawalExecutor.js"
import {
  bridgeRefundEscrowAddress,
  buildExecutorBridgeOut,
} from "../../../src/oxide/withdrawal/executorBridgeOut.js"
import { buildExecutorSwap } from "../../../src/oxide/withdrawal/executorSwap.js"
import { MAINNET_DAI } from "@obsidion/l1-contracts/deposit_tokens.js"

const PORTAL = getAddress(`0x${"0a".repeat(20)}`)
const EXECUTOR = getAddress(`0x${"e0".repeat(20)}`)
const TX = TxHash.fromField(new Fr(7n))
const UNINDEXED = TxHash.fromField(new Fr(8n))
const BROKEN = TxHash.fromField(new Fr(9n))

/** One burn naming EXECUTOR, one failure the node has not indexed, and one it has. */
const recovered = {
  withdrawals: [
    {
      txHash: TX,
      messageHash: new Fr(1n),
      finalizationData: {
        executor: EthAddress.fromString(EXECUTOR),
        amount: 5n,
        proverTip: 0n,
        randomness: new Fr(7n),
        withdrawalSignature: { sLo: new Fr(1n), sHi: new Fr(2n), rLo: new Fr(3n), rHi: new Fr(4n) },
      },
      memo: [],
    },
  ],
  failures: [
    { txHash: UNINDEXED, reason: "no effect" },
    { txHash: BROKEN, reason: "bad chunk" },
  ],
} as unknown as Parameters<typeof readRecoveredWithdrawals>[0]

const node = {
  getTxEffect: async (tx: TxHash) => (tx.equals(BROKEN) ? {} : undefined),
  getTxReceipt: async () => ({ blockNumber: 3 }),
} as unknown as Parameters<typeof readRecoveredWithdrawals>[1]["node"]

const read = (readExecutor: (address: Address) => Promise<WithdrawalExecutor>) =>
  readRecoveredWithdrawals(recovered, { node, portal: PORTAL, readExecutor })

describe("readRecoveredWithdrawals", () => {
  it("reports a burn unread when its executor's terms fail to read, and skips another portal's", async () => {
    const failed = await read(async () => {
      throw new Error("rpc down")
    })
    expect(failed).toEqual({ withdrawals: [], unread: [UNINDEXED.toString(), TX.toString()] })

    const other = { address: EXECUTOR, kind: "sky", portal: EXECUTOR, fee: 0n } as const
    expect(await read(async () => other)).toEqual({
      withdrawals: [],
      unread: [UNINDEXED.toString()],
    })
  })

  it("reports a burn whose receipt names no block unread, and returns it once the block is mined", async () => {
    const recipient = EthAddress.fromNumber(0xa1)
    const [burn] = recovered.withdrawals
    const userPayload = encodePlainWithdrawalPayload({ recipient, relayerTip: 2n })
    const sent = {
      withdrawals: [{ ...burn!, finalizationData: { ...burn!.finalizationData, userPayload } }],
      failures: [],
    } as unknown as typeof recovered
    let mined = false
    const pending = {
      getTxEffect: async () => undefined,
      getTxReceipt: async () => (mined ? { blockNumber: 3 } : {}),
    } as unknown as typeof node
    const plain = { address: EXECUTOR, kind: "plain", portal: PORTAL, fee: 1n } as const
    const scan = () =>
      readRecoveredWithdrawals(sent, {
        node: pending,
        portal: PORTAL,
        readExecutor: async () => plain,
      })

    expect(await scan()).toEqual({ withdrawals: [], unread: [TX.toString()] })
    mined = true
    const { withdrawals, unread } = await scan()
    expect(unread).toEqual([])
    // The request a release builds from, with no wallet to read the burn's recovery events.
    const request = Buffer.from(hexToBytes(withdrawals[0]!.finalizationRequest))
    expect(decodeFinalizationData(request)).toEqual(sent.withdrawals[0]!.finalizationData)
    expect(withdrawals).toMatchObject([
      {
        txHash: TX.toString(),
        blockNumber: 3,
        executor: EXECUTOR,
        withdrawalFee: 1n,
        l1Recipient: getAddress(recipient.toString()),
        amount: 5n,
        relayerTip: 2n,
      },
    ])
  })

  it.each([
    { route: "USDC" as const, minOut: 5_000_000n, daiForGas: 0n },
    { route: "DAI" as const, minOut: 0n, daiForGas: 5n * 10n ** 18n },
  ])(
    "rebuilds a $route payout's minimum, gas share and the nonce its memo names",
    async (terms) => {
      const recipient = EthAddress.fromNumber(0xa3)
      const [burn] = recovered.withdrawals
      const nonce = `0x${"9b".repeat(32)}` as const
      const payout = {
        ...terms,
        recovery: { account: getAddress(recipient.toString()), salt: new Fr(3n) },
        nonce,
      }
      const sent = {
        withdrawals: [
          {
            ...burn!,
            finalizationData: {
              ...burn!.finalizationData,
              userPayload: stablecoinUserPayload(recipient, payout),
            },
            memo: encodeWithdrawalMemo({ stablecoin: { nonce } }),
          },
        ],
        failures: [],
      } as unknown as typeof recovered
      const executor = { address: EXECUTOR, kind: "plain", portal: PORTAL, fee: 1n } as const
      const { withdrawals } = await readRecoveredWithdrawals(sent, {
        node,
        portal: PORTAL,
        readExecutor: async () => executor,
      })
      expect(withdrawals[0]?.stablecoin).toEqual({
        output: terms.route,
        minOut: terms.minOut,
        daiForGas: terms.daiForGas,
        nonce,
      })
    },
  )

  it("leaves a vault move's burn to the moves engine, without reading its executor", async () => {
    const [burn] = recovered.withdrawals
    const memo = encodeWithdrawalMemo({ vaultMove: { nonce: `0x${"ab".repeat(32)}` } })
    const moved = {
      withdrawals: [{ ...burn!, memo }],
      failures: [],
    } as unknown as typeof recovered
    let reads = 0
    const scan = await readRecoveredWithdrawals(moved, {
      node,
      portal: PORTAL,
      readExecutor: async () => {
        reads += 1
        throw new Error("no PORTAL on a MultiStepExecutor")
      },
    })
    expect(scan).toEqual({ withdrawals: [], unread: [] })
    expect(reads).toBe(0)
  })

  const at = (n: number) => getAddress(`0x${n.toString(16).padStart(40, "0")}`)
  const NONCE = `0x${"ab".repeat(32)}` as const
  const ON_EXECUTOR = {
    executor: {
      id: "fea-multistep",
      address: EXECUTOR,
      adapters: {
        makerPsm: at(0xa1),
        curve: at(0xa2),
        across: at(0xa3),
        uniswapV3: at(0xa4),
        weth: at(0xa5),
      },
      recoveryEscrowFactory: at(0xef),
    },
    portal: PORTAL,
    token: MAINNET_DAI.toString() as Address,
    feeJar: at(0x6a),
  }
  const GAS = { dai: 5n * 10n ** 18n, minOut: 2n * 10n ** 15n }
  const BURN = {
    from: AztecAddress.ZERO,
    amount: 100n * 10n ** 18n,
    proverTip: 0n,
    relayerTip: 10n ** 18n,
    fee: 10n ** 17n,
    recovery: { salt: new Fr(3n), account: at(0x7e) },
    nonce: NONCE,
    recipient: at(0x5e),
  }
  const BRIDGE_OUT = buildExecutorBridgeOut(ON_EXECUTOR, {
    ...BURN,
    token: "USDC",
    chainId: 8453,
    acrossFee: 120_000n,
    conversionMinOut: 98_000_000n,
  })

  it.each([
    {
      kind: "a bridge-out",
      operation: () => BRIDGE_OUT.operation,
      route: {
        executorBridge: {
          token: "USDC",
          chainId: 8453,
          recipient: at(0x5e),
          acrossFee: 120_000n,
          minReceived: 98_000_000n - 120_000n,
          refundTo: bridgeRefundEscrowAddress(BRIDGE_OUT.refundEscrow),
          refundEscrow: BRIDGE_OUT.refundEscrow,
          nonce: NONCE,
        },
      },
    },
    {
      kind: "a swapped payout",
      operation: () =>
        buildSwappedExecutorPayout(
          { deployment: ON_EXECUTOR, fee: BURN.fee },
          { ...BURN, output: "USDC", minOut: 90_000_000n, gas: GAS },
        ).operation,
      pays: at(0x5e),
      route: {
        executorSwappedPayout: {
          output: "USDC",
          minOut: 90_000_000n,
          recipient: at(0x5e),
          gas: { ...GAS, wethAdapter: at(0xa5) },
          nonce: NONCE,
        },
      },
    },
    {
      kind: "a swap to ETH",
      operation: () =>
        buildExecutorSwap(ON_EXECUTOR, { ...BURN, minOut: 3n * 10n ** 16n }).operation,
      route: {
        executorSwap: {
          recipient: at(0x5e),
          minOut: 3n * 10n ** 16n,
          wethAdapter: at(0xa5),
          nonce: NONCE,
        },
      },
    },
  ])(
    "reads $kind on the deployment's executor off its route, without reading terms",
    async ({ operation: build, route, pays = EXECUTOR }) => {
      const [burn] = recovered.withdrawals
      const operation = build()
      const onExecutor = {
        withdrawals: [
          {
            ...burn!,
            finalizationData: {
              ...burn!.finalizationData,
              amount: operation.amount,
              userPayload: operation.userPayload,
            },
            memo: operation.recoveryMemo,
          },
        ],
        failures: [],
      } as unknown as typeof recovered
      const readExecutor = async (): Promise<WithdrawalExecutor> => {
        throw new Error("no PORTAL on a MultiStepExecutor")
      }
      const scan = (multiStepExecutor?: Address) =>
        readRecoveredWithdrawals(onExecutor, {
          node,
          portal: PORTAL,
          readExecutor,
          multiStepExecutor,
          feeJar: ON_EXECUTOR.feeJar,
          recoveryEscrowFactory: ON_EXECUTOR.executor.recoveryEscrowFactory,
        })

      const { withdrawals } = await scan(EXECUTOR)
      expect(withdrawals).toMatchObject([
        {
          executor: EXECUTOR,
          l1Recipient: pays,
          withdrawalFee: 10n ** 17n,
          relayerTip: 10n ** 18n,
          ...route,
        },
      ])
      for (const other of [undefined, at(0xe1)]) {
        expect(await scan(other)).toEqual({ withdrawals: [], unread: [] })
      }
    },
  )

  it("reads a payout with no memo as a withdrawal to its recipient, on the deployment's executor only", async () => {
    const [burn] = recovered.withdrawals
    const recipient = at(0x5e)
    const { userPayload } = buildExecutorPayout(
      { deployment: ON_EXECUTOR, fee: BURN.fee },
      { ...BURN, recipient: EthAddress.fromString(recipient) },
    )
    const onExecutor = {
      withdrawals: [
        { ...burn!, finalizationData: { ...burn!.finalizationData, userPayload }, memo: [] },
      ],
      failures: [],
    } as unknown as typeof recovered
    const scan = (feeJar: Address, multiStepExecutor?: Address) =>
      readRecoveredWithdrawals(onExecutor, {
        node,
        portal: PORTAL,
        readExecutor: async () => {
          throw new Error("no PORTAL on a MultiStepExecutor")
        },
        multiStepExecutor,
        feeJar,
      })

    expect((await scan(ON_EXECUTOR.feeJar, EXECUTOR)).withdrawals).toMatchObject([
      {
        executor: EXECUTOR,
        l1Recipient: recipient,
        withdrawalFee: BURN.fee,
        relayerTip: WITHDRAW_RELAYER_TIP,
      },
    ])
    expect(await scan(at(0x99), EXECUTOR)).toEqual({ withdrawals: [], unread: [] })
    expect(await scan(ON_EXECUTOR.feeJar)).toEqual({ withdrawals: [], unread: [TX.toString()] })
  })

  it("reads no bridge-out whose fee pays another address than the deployment's fee jar", async () => {
    const [burn] = recovered.withdrawals
    const { operation } = BRIDGE_OUT
    const onExecutor = {
      withdrawals: [
        {
          ...burn!,
          finalizationData: { ...burn!.finalizationData, userPayload: operation.userPayload },
          memo: operation.recoveryMemo,
        },
      ],
      failures: [],
    } as unknown as typeof recovered
    const readExecutor = async (): Promise<WithdrawalExecutor> => {
      throw new Error("no PORTAL on a MultiStepExecutor")
    }
    expect(
      await readRecoveredWithdrawals(onExecutor, {
        node,
        portal: PORTAL,
        readExecutor,
        multiStepExecutor: EXECUTOR,
        feeJar: at(0x99),
      }),
    ).toEqual({ withdrawals: [], unread: [] })
  })

  it("reads an unwrap on the deployment's MultiStepExecutor off its route, and no other's", async () => {
    const [burn] = recovered.withdrawals
    const wethAdapter = getAddress(`0x${"ad".repeat(20)}`)
    const jar = getAddress(`0x${"6a".repeat(20)}`)
    const recipient = getAddress(`0x${"b0".repeat(20)}`)
    const nonce = `0x${"77".repeat(32)}` as const
    const { operation } = buildExecutorUnwrap(
      {
        executor: { id: "fea-multistep", address: EXECUTOR, adapters: { weth: wethAdapter } },
        portal: PORTAL,
        token: getAddress(`0x${"c0".repeat(20)}`),
        feeJar: jar,
      },
      {
        from: AztecAddress.fromNumberUnsafe(2),
        amount: 1_000n,
        proverTip: 0n,
        relayerTip: 30n,
        fee: 7n,
        recipient,
        recovery: { salt: new Fr(3n), account: getAddress(`0x${"0b".repeat(20)}`) },
        nonce,
      },
    )
    const unwrapped = {
      withdrawals: [
        {
          ...burn!,
          finalizationData: {
            ...burn!.finalizationData,
            executor: operation.executor,
            amount: operation.amount,
            proverTip: operation.proverTip,
            userPayload: operation.userPayload,
          },
          memo: operation.recoveryMemo,
        },
      ],
      failures: [],
    } as unknown as typeof recovered
    const scan = (deps: { multiStepExecutor?: Address; feeJar?: Address }) =>
      readRecoveredWithdrawals(unwrapped, {
        node,
        portal: PORTAL,
        readExecutor: async () => {
          throw new Error("no PORTAL on a MultiStepExecutor")
        },
        ...deps,
      })

    expect(await scan({ multiStepExecutor: EXECUTOR, feeJar: jar })).toEqual({
      withdrawals: [
        expect.objectContaining({
          txHash: TX.toString(),
          executor: EXECUTOR,
          amount: 1_000n,
          relayerTip: 30n,
          withdrawalFee: 7n,
          executorUnwrap: { recipient, fee: 7n, nonce },
        }),
      ],
      unread: [],
    })
    // Another executor's burn, or a fee paid elsewhere than the fee jar, is no unwrap of this deployment's.
    for (const deps of [
      {},
      { multiStepExecutor: PORTAL, feeJar: jar },
      { multiStepExecutor: EXECUTOR, feeJar: PORTAL },
    ]) {
      expect(await scan(deps)).toEqual({ withdrawals: [], unread: [] })
    }
  })

  const failingDeps = (sighted: string[]) => ({
    node,
    portal: PORTAL,
    readExecutor: async (): Promise<WithdrawalExecutor> => {
      throw new Error("rpc down")
    },
    onSighted: (txHash: string) => void sighted.push(txHash),
  })

  it("tells `onSighted` of a vault move's burn, which the scan still leaves out", async () => {
    const [burn] = recovered.withdrawals
    const memo = encodeWithdrawalMemo({ vaultMove: { nonce: `0x${"ab".repeat(32)}` } })
    const moved = { withdrawals: [{ ...burn!, memo }], failures: [] } as unknown as typeof recovered
    const sighted: string[] = []

    expect(await readRecoveredWithdrawals(moved, failingDeps(sighted))).toEqual({
      withdrawals: [],
      unread: [],
    })
    expect(sighted).toEqual([TX.toString()])
  })

  it("tells `onSighted` of each burn it could not read, and still reports them unread", async () => {
    const sighted: string[] = []

    expect(await readRecoveredWithdrawals(recovered, failingDeps(sighted))).toEqual({
      withdrawals: [],
      unread: [UNINDEXED.toString(), TX.toString()],
    })
    expect(sighted).toEqual([UNINDEXED.toString(), TX.toString()])
  })
})
