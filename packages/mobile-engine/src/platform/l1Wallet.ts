// The wallet the app connected, as the engine signs L1 transfers with it.
import { WalletError } from "@obsidion/core/errors"
import {
  isWalletDisconnect,
  isWalletRejection,
  isWrongNetwork,
  withoutWalletNamespace,
  type Eip1193,
  type PlatformL1Wallet,
} from "@obsidion/front-core/headless"
import { l1ChainFor } from "@obsidion/wallet-features/flows/walletChains"
import { createWalletClient, custom, type Hex } from "viem"

/** Signing clients over `provider`, the wallet the app connected, on the chain a call asks for. */
export function providerL1Wallet(provider: Eip1193): PlatformL1Wallet {
  return {
    async clients(chainId, from) {
      const hex = `0x${chainId.toString(16)}`
      if ((await provider.request({ method: "eth_chainId" })) !== hex)
        await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: hex }] })
      const chain = l1ChainFor(chainId)
      const walletClient = createWalletClient({
        chain,
        transport: custom(withoutWalletNamespace(provider)),
      })
      const addresses = await walletClient.getAddresses()
      const account = from
        ? addresses.find((a) => a.toLowerCase() === from.toLowerCase())
        : addresses[0]
      if (!account) throw new WalletError("unknown", from ?? "no account connected")
      return { walletClient, account: account as Hex, chain }
    },
    isDisconnect: isWalletDisconnect,
    isRejection: isWalletRejection,
    isWrongNetwork,
    isPromptOpen: (error) => error instanceof WalletError && error.code === "wallet.promptOpen",
  }
}
