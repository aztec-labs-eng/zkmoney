/**
 * L1 reads over a `RecoveryEscrow`, which holds a bridge's refund until its owner recovers it. The
 * escrow gets its code from its first recovery.
 */
import { RecoveryEscrowAbi } from "@obsidion/l1-contracts/artifacts.js"
import {
  erc20Abi,
  isAddressEqual,
  parseEventLogs,
  type Address,
  type Hex,
  type PublicClient,
} from "viem"

/** What a recovery moved out of an escrow, and where. */
export interface EscrowRecovery {
  txHash: Hex
  target: Address
  token: Address
  /** Base units of `token`. */
  amount: bigint
}

export interface RecoveryEscrowReader {
  /** `token` held at the escrow. */
  tokenBalance(token: Address, escrow: Address): Promise<bigint>
  isDeployed(escrow: Address): Promise<boolean>
  /**
   * The escrow's first recovery of `token` from the block of tx `release`, which funded the bridge.
   * Undefined when none is in the lookback window; an RPC failure throws.
   */
  recoveredSince(
    escrow: Address,
    token: Address,
    release: Hex,
  ): Promise<EscrowRecovery | undefined>
  /** The escrow's recovery that tx `txHash` logged. */
  recoveredIn(txHash: Hex, escrow: Address): Promise<EscrowRecovery | undefined>
}

const MAX_LOOKBACK_BLOCKS = 50_000n
/** Keeps each `getLogs` range bounded (PAYG RPC). */
const LOG_RANGE_BLOCKS = 10_000n

export class L1RecoveryEscrowReader implements RecoveryEscrowReader {
  constructor(private readonly client: PublicClient) {}

  tokenBalance(token: Address, escrow: Address): Promise<bigint> {
    return this.client.readContract({
      address: token,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [escrow],
    })
  }

  async isDeployed(escrow: Address): Promise<boolean> {
    const code = await this.client.getCode({ address: escrow })
    return code !== undefined && code !== "0x"
  }

  async recoveredSince(
    escrow: Address,
    token: Address,
    release: Hex,
  ): Promise<EscrowRecovery | undefined> {
    const { blockNumber: released } = await this.client.getTransactionReceipt({ hash: release })
    // Uncached: viem caches the head for a polling interval, and a lagging head misses the log of
    // the recovery whose emptied balance the caller just read.
    const head = await this.client.getBlockNumber({ cacheTime: 0 })
    const window = head > MAX_LOOKBACK_BLOCKS ? head - MAX_LOOKBACK_BLOCKS : 0n
    // After a release older than the window, a window's length past it is read first, since the
    // recovery most likely follows it closely, then the window before the head.
    const spans: [bigint, bigint][] =
      released < window
        ? [
            [released, min(released + MAX_LOOKBACK_BLOCKS, window - 1n)],
            [window, head],
          ]
        : [[released, head]]
    for (const [fromBlock, toBlock] of spans) {
      for (let start = fromBlock; start <= toBlock; start += LOG_RANGE_BLOCKS) {
        const [log] = await this.client.getContractEvents({
          address: escrow,
          abi: RecoveryEscrowAbi,
          eventName: "EscrowRecovered",
          args: { token },
          fromBlock: start,
          toBlock: min(start + LOG_RANGE_BLOCKS - 1n, toBlock),
          strict: true,
        })
        if (log) return recovery(log)
      }
    }
    return undefined
  }

  async recoveredIn(txHash: Hex, escrow: Address): Promise<EscrowRecovery | undefined> {
    const { logs } = await this.client.getTransactionReceipt({ hash: txHash })
    const log = parseEventLogs({ abi: RecoveryEscrowAbi, eventName: "EscrowRecovered", logs }).find(
      ({ address }) => isAddressEqual(address, escrow),
    )
    return log && recovery(log)
  }
}

const min = (a: bigint, b: bigint) => (a < b ? a : b)

const recovery = ({
  transactionHash: txHash,
  args: { token, target, amount },
}: {
  transactionHash: Hex
  args: { token: Address; target: Address; amount: bigint }
}): EscrowRecovery => ({ txHash, target, token, amount })
