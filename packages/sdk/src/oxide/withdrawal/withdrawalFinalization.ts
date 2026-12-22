import { OxidePortalAbi } from "@oxide/l1-contracts/artifacts.js"
import { StablecoinWithdrawalExecutorAbi } from "@obsidion/l1-contracts/artifacts.js"
import { MAINNET_WETH } from "@obsidion/app-client/executors/stablecoin_withdrawal_quote.js"
import {
  erc20Abi,
  isAddressEqual,
  parseAbi,
  parseEventLogs,
  TransactionReceiptNotFoundError,
  type Address,
  type Hex,
  type PublicClient,
} from "viem"
import { readBlockTimeMs } from "../../services/sipa/sipaClaim.js"
import type { L1LogPosition } from "../escrow/l1LogPosition.js"

export interface ResolveL1TxHashOptions {
  fromBlock?: bigint
  toBlock?: bigint
}

export interface WithdrawalFinalizationReader {
  isSpent(withdrawalId: Hex): Promise<boolean>
  resolveL1TxHash(withdrawalId: Hex, options?: ResolveL1TxHashOptions): Promise<Hex | undefined>
  l1TxTimestampMs?(txHash: Hex): Promise<number | undefined>
  receivedIn?(txHash: Hex, recipient: Address): Promise<bigint | undefined>
  ethUnwrappedIn?(txHash: Hex, unwrapper: Address): Promise<bigint>
  recoveryIn?(
    txHash: Hex,
    executor: Address,
    withdrawalId: Hex,
  ): Promise<WithdrawalRecovery | undefined>
  releaseIn?(txHash: Hex, withdrawalId: Hex): Promise<L1LogPosition | undefined>
}

export interface WithdrawalRecovery {
  recipient: Address
  amount: bigint
}

export interface WithdrawalFinalizationReaderConfig {
  portal: Hex
  maxLookbackBlocks?: bigint
  logRangeBlocks?: bigint
}

const WETH_WITHDRAWAL_ABI = parseAbi(["event Withdrawal(address indexed src, uint256 wad)"])

const WITHDRAWAL_FLOW = 0

const DEFAULT_MAX_LOOKBACK_BLOCKS = 50_000n
const DEFAULT_LOG_RANGE_BLOCKS = 10_000n

export function isWithdrawalSpent(
  client: Pick<PublicClient, "readContract">,
  portal: Hex,
  withdrawalId: Hex,
): Promise<boolean> {
  return client.readContract({
    address: portal,
    abi: OxidePortalAbi,
    functionName: "$isWithdrawalSpent",
    args: [withdrawalId],
  }) as Promise<boolean>
}

export async function readWithdrawalRelease(
  client: Pick<PublicClient, "getContractEvents">,
  portal: Hex,
  withdrawalId: Hex,
  fromBlock: bigint,
  toBlock: bigint,
): Promise<{ txHash: Hex; blockNumber: bigint; logIndex: number } | undefined> {
  const logs = await client.getContractEvents({
    address: portal,
    abi: OxidePortalAbi,
    eventName: "WithdrawalOrRefund",
    args: { flow: WITHDRAWAL_FLOW, nullifier: withdrawalId },
    fromBlock,
    toBlock,
    strict: true,
  })
  const [log] = logs
  return (
    log && { txHash: log.transactionHash, blockNumber: log.blockNumber, logIndex: log.logIndex }
  )
}

export class L1WithdrawalFinalizationReader implements WithdrawalFinalizationReader {
  private readonly portal: Hex
  private readonly maxLookbackBlocks: bigint
  private readonly logRangeBlocks: bigint

  constructor(private readonly client: PublicClient, config: WithdrawalFinalizationReaderConfig) {
    this.portal = config.portal.toLowerCase() as Hex
    this.maxLookbackBlocks = config.maxLookbackBlocks ?? DEFAULT_MAX_LOOKBACK_BLOCKS
    this.logRangeBlocks = config.logRangeBlocks ?? DEFAULT_LOG_RANGE_BLOCKS
  }

  isSpent(withdrawalId: Hex): Promise<boolean> {
    return isWithdrawalSpent(this.client, this.portal, withdrawalId)
  }

  async resolveL1TxHash(
    withdrawalId: Hex,
    options?: ResolveL1TxHashOptions,
  ): Promise<Hex | undefined> {
    const toBlock = options?.toBlock ?? (await this.client.getBlockNumber())
    const fromBlock =
      options?.fromBlock ??
      (toBlock > this.maxLookbackBlocks ? toBlock - this.maxLookbackBlocks : 0n)

    for (let start = fromBlock; start <= toBlock; start += this.logRangeBlocks) {
      const end =
        start + this.logRangeBlocks - 1n < toBlock ? start + this.logRangeBlocks - 1n : toBlock
      const release = await readWithdrawalRelease(
        this.client,
        this.portal,
        withdrawalId,
        start,
        end,
      )
      if (release) return release.txHash
    }
    return undefined
  }

  async l1TxTimestampMs(txHash: Hex): Promise<number | undefined> {
    try {
      const { blockNumber } = await this.client.getTransactionReceipt({ hash: txHash })
      return await readBlockTimeMs(this.client, blockNumber)
    } catch {
      return undefined
    }
  }

  async recoveryIn(
    txHash: Hex,
    executor: Address,
    withdrawalId: Hex,
  ): Promise<WithdrawalRecovery | undefined> {
    const { logs } = await this.client.getTransactionReceipt({ hash: txHash })
    const recovered = parseEventLogs({
      abi: StablecoinWithdrawalExecutorAbi,
      eventName: "Recovered",
      logs,
      args: { withdrawalId },
    }).find((log) => isAddressEqual(log.address, executor))
    return recovered && { recipient: recovered.args.recipient, amount: recovered.args.amount }
  }

  async releaseIn(txHash: Hex, withdrawalId: Hex): Promise<L1LogPosition | undefined> {
    const receipt = await this.client
      .getTransactionReceipt({ hash: txHash })
      .catch((e: unknown) => {
        if (e instanceof TransactionReceiptNotFoundError) return undefined
        throw e
      })
    if (!receipt) return undefined
    const { logs } = receipt
    const release = parseEventLogs({
      abi: OxidePortalAbi,
      eventName: "WithdrawalOrRefund",
      logs,
      args: { flow: WITHDRAWAL_FLOW, nullifier: withdrawalId },
    }).find((log) => isAddressEqual(log.address, this.portal))
    return release && { blockNumber: release.blockNumber, logIndex: release.logIndex }
  }

  async ethUnwrappedIn(txHash: Hex, unwrapper: Address): Promise<bigint> {
    const { logs } = await this.client.getTransactionReceipt({ hash: txHash })
    return parseEventLogs({
      abi: WETH_WITHDRAWAL_ABI,
      eventName: "Withdrawal",
      logs,
      args: { src: unwrapper },
    })
      .filter((log) => isAddressEqual(log.address, MAINNET_WETH.toString()))
      .reduce((sum, log) => sum + log.args.wad, 0n)
  }

  async receivedIn(txHash: Hex, recipient: Address): Promise<bigint | undefined> {
    try {
      const { logs } = await this.client.getTransactionReceipt({ hash: txHash })
      return parseEventLogs({
        abi: erc20Abi,
        eventName: "Transfer",
        logs,
        args: { to: recipient },
      }).reduce((sum, log) => sum + log.args.value, 0n)
    } catch {
      return undefined
    }
  }
}
