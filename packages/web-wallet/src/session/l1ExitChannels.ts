/**
 * How an L1 exit reaches the chain. Two channels, because the desktop launcher's Chrome profile
 * carries no wallet extension: an injected wallet both pays the gas and receives the funds, while
 * the launcher hands the prepared transaction to a helper page in the user's default browser and
 * the funds go to an address the user types (any EOA can submit — only `target` is paid).
 */
import type { Hex, PublicClient } from "viem"
import type { Config } from "wagmi"
import type { Pace } from "@obsidion/core/cadence"
import {
  L1_RECEIPT_POLL_MS,
  walletExitChannel,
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

/** The injected wallet's exit channel. `readClient` replaces the app's RPC where it can't be reached. */
export function injectedWalletChannel(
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
  return walletExitChannel(
    { clients: (chainId, from) => getL1Clients(opts.wagmi, chainId, from) },
    {
      chainId: config.l1ChainId,
      publicClient: opts.readClient ?? l1PublicClient(config),
      pace: opts.pace,
      from: opts.from,
      onStage: opts.onStage,
    },
  )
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
    waitForReceipt: async (hash) => {
      params.onStage?.("confirming")
      const receipt = await params.publicClient.waitForTransactionReceipt({
        hash,
        pollingInterval: params.pace.foreignMs(L1_RECEIPT_POLL_MS),
      })
      return receipt.status === "success"
    },
  }
}
