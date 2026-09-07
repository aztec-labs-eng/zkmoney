/**
 * L1 reads over a swap-on-withdraw escrow, for the client that has to notice when nobody runs the
 * swap. Oxide's relayer drops an operation whose `deployAndExecute` keeps reverting and exposes no
 * status, so the wallet watches the escrow itself: its DAI balance says whether it is still funded,
 * its code says whether a `deployAndExecute` (or deploy-only `deploy`) ever ran, and a
 * `deployAndExecute` simulation says whether the route can deliver at all.
 */
import {
  BaseError,
  ContractFunctionRevertedError,
  erc20Abi,
  type Address,
  type Hex,
  type PublicClient,
} from "viem"
import { SwapEscrowFactoryAbi, type SwapEscrowArgs } from "@oxide/l1-contracts"

export interface SwapEscrowReader {
  /** DAI held at the escrow. Zero once the swap ran or the DAI was recovered. */
  daiBalance(escrow: Address): Promise<bigint>
  /** Whether the escrow has code. A clone only appears through `deployAndExecute` or `deploy`. */
  isDeployed(escrow: Address): Promise<boolean>
  /**
   * Whether `factory.deployAndExecute(args)` would succeed now. False only on a contract revert (a min-out
   * miss, an ETH recipient that rejects ETH); an RPC failure throws so the caller retries.
   */
  deploySimulates(factory: Address, args: SwapEscrowArgs): Promise<boolean>
  /**
   * Best-effort tx of the `SwapEscrowExecuted(escrow)` log, for the explorer link. Undefined when
   * none is found in the lookback window. Never throws.
   */
  executedTxHash(factory: Address, escrow: Address): Promise<Hex | undefined>
}

export interface SwapEscrowReaderConfig {
  /** The withdrawn token (`tuple.token`). */
  dai: Address
  /** Cap on the backward log scan. Default 50_000. */
  maxLookbackBlocks?: bigint
  /** Per-`getLogs` chunk size, keeping ranges bounded (PAYG RPC). Default 10_000. */
  logRangeBlocks?: bigint
}

const DEFAULT_MAX_LOOKBACK_BLOCKS = 50_000n
const DEFAULT_LOG_RANGE_BLOCKS = 10_000n

export class L1SwapEscrowReader implements SwapEscrowReader {
  private readonly dai: Address
  private readonly maxLookbackBlocks: bigint
  private readonly logRangeBlocks: bigint

  constructor(private readonly client: PublicClient, config: SwapEscrowReaderConfig) {
    this.dai = config.dai
    this.maxLookbackBlocks = config.maxLookbackBlocks ?? DEFAULT_MAX_LOOKBACK_BLOCKS
    this.logRangeBlocks = config.logRangeBlocks ?? DEFAULT_LOG_RANGE_BLOCKS
  }

  daiBalance(escrow: Address): Promise<bigint> {
    return this.client.readContract({
      address: this.dai,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [escrow],
    })
  }

  async isDeployed(escrow: Address): Promise<boolean> {
    const code = await this.client.getCode({ address: escrow })
    return code !== undefined && code !== "0x"
  }

  async deploySimulates(factory: Address, args: SwapEscrowArgs): Promise<boolean> {
    try {
      await this.client.simulateContract({
        address: factory,
        abi: SwapEscrowFactoryAbi,
        functionName: "deployAndExecute",
        args: [args] as never,
        // `deployAndExecute` pays its caller the tip, and an ERC20 refuses the zero address, so the simulation
        // needs a real payee. The recipient is one the escrow already commits to.
        account: args.recipient,
      })
      return true
    } catch (err) {
      if (err instanceof BaseError && err.walk((e) => e instanceof ContractFunctionRevertedError)) {
        return false
      }
      // A revert without decodable data still surfaces as an execution error carrying "reverted".
      if (err instanceof BaseError && /revert/i.test(err.shortMessage)) return false
      throw err
    }
  }

  async executedTxHash(factory: Address, escrow: Address): Promise<Hex | undefined> {
    try {
      const toBlock = await this.client.getBlockNumber()
      const fromBlock = toBlock > this.maxLookbackBlocks ? toBlock - this.maxLookbackBlocks : 0n
      for (let start = fromBlock; start <= toBlock; start += this.logRangeBlocks) {
        const end =
          start + this.logRangeBlocks - 1n < toBlock ? start + this.logRangeBlocks - 1n : toBlock
        const logs = await this.client.getContractEvents({
          address: factory,
          abi: SwapEscrowFactoryAbi,
          eventName: "SwapEscrowExecuted",
          args: { escrow },
          fromBlock: start,
          toBlock: end,
          strict: true,
        })
        const hit = logs.find((log) => log.transactionHash)
        if (hit?.transactionHash) return hit.transactionHash
      }
      return undefined
    } catch {
      return undefined
    }
  }
}
