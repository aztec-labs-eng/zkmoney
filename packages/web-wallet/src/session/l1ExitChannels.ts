/**
 * How an L1 exit reaches the chain. Two channels, because the desktop launcher's Chrome profile
 * carries no wallet extension: an injected wallet both pays the gas and receives the funds, while
 * the launcher hands the prepared transaction to a helper page in the user's default browser and
 * the funds go to an address the user types (any EOA can submit — only `target` is paid).
 */
import type { Hex, PublicClient } from "viem"
import type { Config } from "wagmi"
import type { Pace } from "@obsidion/core/cadence"
import { WalletError } from "@obsidion/core/errors"
import {
  L1_RECEIPT_POLL_MS,
  type HelperPageChannelParams,
  type L1ExitChannel,
  type L1ExitStage,
  type Page,
} from "@obsidion/front-core"
import type { WebWalletConfig } from "../config/env"
import { l1ChainFor } from "@obsidion/wallet-features/flows/walletChains"
import { l1PublicClient } from "../config/oxideTuple"
import { submitViaDesktopBridge } from "../platform/desktopBridge"
import { getL1Clients } from "./l1Wallet"
import copy from "./l1ExitChannels.copy"

/** How an exit channel waits for a receipt, polling `client`. */
function receiptWait(
  client: PublicClient,
  opts: { pace: Pick<Pace, "foreignMs">; onStage?: (stage: L1ExitStage) => void },
): L1ExitChannel["waitForReceipt"] {
  return async (hash, onReplaced) => {
    opts.onStage?.("confirming")
    const receipt = await client.waitForTransactionReceipt({
      hash,
      pollingInterval: opts.pace.foreignMs(L1_RECEIPT_POLL_MS),
      onReplaced:
        onReplaced &&
        (({ reason }) => {
          if (reason !== "repriced") onReplaced()
        }),
    })
    return receipt.status === "success"
  }
}

/**
 * The injected wallet pays the gas and is itself the destination. Receipts are polled over the
 * app's own RPC, not the wallet's: connected over a scanned QR the wallet is a phone behind a
 * WalletConnect relay, and plenty of mobile wallets answer no reads at all. `readClient` overrides
 * that for callers whose environment cannot reach the RPC.
 */
export async function injectedWalletChannel(
  config: WebWalletConfig,
  opts: {
    wagmi: Config
    from?: Hex
    onStage?: (stage: L1ExitStage) => void
    readClient?: PublicClient
    /** The page's: the receipt wait polls at its interval. */
    pace: Pick<Pace, "foreignMs">
  },
): Promise<L1ExitChannel> {
  const { walletClient, account, chain } = await getL1Clients(
    opts.wagmi,
    config.l1ChainId,
    opts.from,
  )
  const publicClient = opts.readClient ?? l1PublicClient(config)
  return {
    target: account,
    sendTransaction: async (to, data) => {
      const block = await publicClient.getBlock({ blockTag: "latest" })
      // EIP-7825 caps individual transactions on Ethereum and Sepolia independently of the
      // block limit. Local/other chains retain their own block limit.
      const transactionCap = chain.id === 1 || chain.id === 11155111 ? 16_777_216n : block.gasLimit
      const limit = block.gasLimit < transactionCap ? block.gasLimit : transactionCap
      // Bound the estimate too: some RPCs otherwise simulate against the larger block limit.
      // Propagate estimation errors before signing; never let a wallet substitute a fallback.
      const estimate = await publicClient.estimateGas({ to, data, account, gas: limit })
      if (estimate > limit) {
        throw new WalletError(
          "tx.overGasLimit",
          `gas estimate ${estimate} exceeds the limit ${limit}`,
        )
      }
      const buffered = (estimate * 120n + 99n) / 100n
      const gas = buffered < limit ? buffered : limit
      opts.onStage?.("signing")
      return walletClient.sendTransaction({ to, data, account, chain, gas })
    },
    waitForReceipt: receiptWait(publicClient, opts),
  }
}

/**
 * The desktop helper page's channel. `destination` is typed by the user on the deposit exits; on a
 * withdrawal finalize it is the withdrawal's own recipient, which takes the relayer tip. The
 * network row is appended to `display`.
 */
export interface DesktopBridgeChannelParams extends HelperPageChannelParams {
  /** The page's: the receipt wait polls at its interval. */
  pace: Pick<Pace, "foreignMs">
  /** The page's: the helper page's status reads wait on it. */
  clock: Pick<Page, "now" | "seconds">
}

/** Submission through the desktop launcher's helper page in the user's default browser. */
export function desktopBridgeChannel(params: DesktopBridgeChannelParams): L1ExitChannel {
  return {
    target: params.destination,
    sendTransaction: (to, data) => {
      params.onStage?.("awaiting-browser")
      return submitViaDesktopBridge(
        {
          onHelperOpened: params.onHelperOpened,
          tx: { from: params.from, to, data, chainId: params.chainId },
          display: {
            title: params.display.title,
            lines: [...params.display.lines, [copy.network, l1ChainFor(params.chainId).name]],
          },
        },
        params.clock,
      )
    },
    waitForReceipt: receiptWait(params.publicClient, params),
  }
}
