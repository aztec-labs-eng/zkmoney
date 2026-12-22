import { useCallback } from "react"
import type { Hex } from "viem"
import type { Config } from "wagmi"
import { useAccountModal, useConnectModal } from "@rainbow-me/rainbowkit"
import { useStore } from "@obsidion/front-core/react"
import { useSession } from "./session"
import { wrongChain } from "./l1Wallet"
import type { ConnectedWallet } from "@obsidion/front-core"

interface L1WalletState {
  account: Hex | null
  accounts: Hex[]
  chainId: number | null
  walletName: string | null
  connecting: boolean
  wrongChain: boolean
  connect: () => Promise<void>
  pickerOpen: boolean
  connectAnother: (then?: (wallet: ConnectedWallet) => void) => void
  disconnect: () => void
  switchNetwork: () => Promise<boolean>
  selectAccount: (account: Hex) => void
  switchAccount: (prefer?: Hex) => Promise<boolean | void>
  wagmi: Config
}

export function useL1Wallet(opts?: { expectedChainId?: number; rpcUrl?: string }): L1WalletState {
  const { page } = useSession()
  const l1 = page.l1Wallet
  const view = useStore(l1.view)
  const { openConnectModal, connectModalOpen } = useConnectModal()
  const { openAccountModal } = useAccountModal()
  const pickerOpen = connectModalOpen || view.pickerOpen

  const connectAnother = useCallback(
    (then?: (wallet: ConnectedWallet) => void) =>
      void l1.connectAnother().then((wallet) => wallet && then?.(wallet)),
    [l1],
  )
  const connect = useCallback(async () => {
    ;(openAccountModal ?? openConnectModal)?.()
  }, [openAccountModal, openConnectModal])
  const expectedChainId = opts?.expectedChainId
  const switchNetwork = useCallback(
    async () => expectedChainId != null && l1.switchNetwork(expectedChainId),
    [expectedChainId, l1],
  )

  return {
    account: view.account,
    accounts: view.accounts,
    chainId: view.chainId,
    walletName: view.walletName,
    connecting: view.connecting,
    wrongChain: wrongChain(view, expectedChainId),
    connect,
    pickerOpen,
    connectAnother,
    disconnect: l1.disconnect,
    switchNetwork,
    selectAccount: l1.selectAccount,
    switchAccount: l1.switchAccount,
    wagmi: page.wagmi,
  }
}
