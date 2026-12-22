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

export async function injectedWalletChannel(
  config: WebWalletConfig,
  opts: {
    wagmi: Config
    from?: Hex
    onStage?: (stage: L1ExitStage) => void
    readClient?: PublicClient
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
      const transactionCap = chain.id === 1 || chain.id === 11155111 ? 16_777_216n : block.gasLimit
      const limit = block.gasLimit < transactionCap ? block.gasLimit : transactionCap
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
    waitForReceipt: async (hash) => {
      opts.onStage?.("confirming")
      const receipt = await publicClient.waitForTransactionReceipt({
        hash,
        pollingInterval: opts.pace.foreignMs(L1_RECEIPT_POLL_MS),
      })
      return receipt.status === "success"
    },
  }
}

export interface DesktopBridgeChannelParams extends HelperPageChannelParams {
  pace: Pick<Pace, "foreignMs">
  clock: Pick<Page, "now" | "seconds">
}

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
