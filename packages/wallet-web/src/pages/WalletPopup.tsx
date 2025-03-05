import { useEffect, useState } from "react"
import { obsidionLogoDark2, obsidionLogoLight2 } from "src/assets"
import {
  RpcQueueRequest,
  rpcError,
  rpcResult,
  ExtraParams,
  AccountStorage,
  KernelAccountWalletWithKey,
  AccountTokenService,
  NetworkStorage,
} from "src/backend"
import { popupAccountManager } from "src/backend/rpc/popupAccountManager"
import { UIState } from "src/backend/rpc/popupUIManager"
import { UIManager } from "src/backend/rpc/popupUIManager"
import { ConnectWallet, ConfirmTx, Login, AddToken } from "src/components"
import { ConfirmAuthWit } from "src/components/popups/ConfirmAuthWit"
import { useWC } from "src/hooks/useWC"
import { GlobeIcon, NetworkIcon } from "lucide-react"

export function WalletPopup() {
  const { pxe, handleGetAccount, handleSendSecretKey } = popupAccountManager()
  const { rpcService, wcService, sendWCLoadReq, reownUri } = useWC()

  const [uiState, setUiState] = useState<UIState>({ component: null })
  const [uiManager, setUiManager] = useState<UIManager | undefined>(undefined)
  const [currentNetwork, setCurrentNetwork] = useState<string>("")

  useEffect(() => {
    setUiManager(new UIManager())
    // Initialize current network
    const network = NetworkStorage.getNetwork()
    if (network) {
      const networkName = network.type.charAt(0).toUpperCase() + network.type.slice(1)
      setCurrentNetwork(networkName)
    }
  }, [])

  console.log("rpcService.queue:", rpcService?.queue)
  console.log("rpcService: ", rpcService)

  useEffect(() => {
    if (!uiManager) return
    uiManager.on("stateChanged", setUiState)
    return () => {
      uiManager.removeListener("stateChanged", setUiState)
    }
  }, [uiManager])

  useEffect(() => {
    console.log("useEffect in WalletPopup: ", rpcService, wcService)
    if (!rpcService) return

    // Handler for queue updates
    const handleQueueUpdate = async (queue: RpcQueueRequest[]) => {
      console.log("Queue updated:", queue)

      if (!uiManager) {
        console.log("uiManager not found")
        return
      }

      if (!rpcService) {
        console.log("rpcService not found")
        return
      }

      if (queue.length === 0) {
        console.log("queue is empty")
        return
      }

      const latestRequest = queue[queue.length - 1]

      // check if acc exists
      const accLen = AccountStorage.getAccounts().length
      if (accLen == 0) {
        setUiState({ component: "Login" })
        return
      }

      let account: KernelAccountWalletWithKey
      let extraParams = { uiManager } as ExtraParams // Initialize extraParams with uiManager

      switch (latestRequest.rpcRequest.method) {
        case "aztec_requestAccounts":
          if (!wcService || !reownUri) {
            console.log("wcService, reownUri, uiManager not found")
            return
          }

          extraParams = {
            ...extraParams,
            wcService: wcService,
            reownUri: reownUri,
            sendWCLoadReq: sendWCLoadReq,
          }

          break
        case "aztec_sendTransaction":
          account = await handleGetAccount()
          extraParams = {
            ...extraParams,
            account: account,
          }
          break
        case "wallet_watchAssets":
          account = await handleGetAccount()
          if (!pxe) {
            console.log("pxe not found")
            return
          }
          extraParams = {
            ...extraParams,
            accountTokenService: new AccountTokenService(pxe, account),
          }
          break
        default:
          break
      }

      try {
        const methodResult = await rpcService.executeMethod(
          latestRequest.rpcRequest.method,
          latestRequest.rpcRequest.params,
          extraParams,
        )

        console.log("methodResult: ", methodResult)
        const result = rpcResult({ id: latestRequest.rpcRequest.id }, methodResult)

        console.log("message: ", {
          requestId: latestRequest.requestId,
          data: result,
        })

        rpcService.postMessage(
          { requestId: latestRequest.requestId, data: result },
          latestRequest.requesterId, // This is the origin
          latestRequest.source,
        )
      } catch (error) {
        console.log("error: ", error)

        const message = error instanceof Error ? error.message : String(error)
        console.log("message: ", message)

        const rpcErrorResult = rpcError(
          { id: latestRequest.rpcRequest.id },
          {
            code: -32000,
            message,
          },
        )

        console.log("rpcErrorResult: ", rpcErrorResult)

        // Send error response back to the app
        rpcService.postMessage(
          { requestId: latestRequest.requestId, data: rpcErrorResult },
          latestRequest.requesterId,
          latestRequest.source,
        )

        latestRequest.promise.reject(error)
      } finally {
        rpcService.removeFromQueue(latestRequest.id)
      }
    }

    // Subscribe to the 'queueUpdated' event
    rpcService.on("queueUpdated", handleQueueUpdate)

    // Initialize with the current queue state
    handleQueueUpdate(rpcService.queue)

    // Cleanup the event listener on unmount or when rpcService changes
    return () => {
      rpcService.off("queueUpdated", handleQueueUpdate)
    }
  }, [rpcService, wcService, pxe, reownUri, uiManager])

  const handleLogin = async (secretKey: string) => {
    console.log("handleLogin...")
    await handleSendSecretKey(secretKey)
    setUiState({ component: "ConnectWallet" })
  }

  return (
    <div className="w-full min-h-[100svh] h-full flex flex-col overflow-hidden bg-gradient-to-br from-white to-gray-50 dark:from-gray-900 dark:to-gray-800 shadow-2xl">
      {/* Header - always visible */}
      <header className="flex items-center pt-3 pb-3 px-6 border-b border-gray-100 dark:border-gray-700">
        <div className="flex items-center gap-3">
          <img src={obsidionLogoDark2} alt="Obsidion Logo" className="h-7 hidden dark:block" />
          <img src={obsidionLogoLight2} alt="Obsidion Logo" className="h-7 dark:hidden" />
        </div>
        {/* Network indicator */}
        <div className="ml-auto flex items-center">
          <div className="px-3 py-2 rounded-md text-xs font-medium bg-purple-100 dark:bg-blue-900 text-purple-800 dark:text-blue-200 flex items-center gap-1.5">
            <NetworkIcon size={14} />
            {currentNetwork}
          </div>
        </div>
      </header>

      {/* Main content area */}
      <main className="relative flex-1 h-full overflow-hidden">
        {/* Loading state */}
        {uiState.component === null && (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-white/80 dark:bg-gray-900/80 backdrop-blur-sm">
            <div className="w-16 h-16 mb-4 relative">
              <div className="absolute inset-0 rounded-full border-4 border-purple-200 dark:border-blue-900"></div>
              <div className="absolute inset-0 rounded-full border-4 border-t-purple-600 dark:border-t-blue-500 animate-spin"></div>
            </div>
            <p className="text-gray-600 dark:text-gray-400 text-lg">Initializing wallet...</p>
          </div>
        )}

        {/* Component rendering */}
        <div
          className={`h-full ${
            uiState.component === null ? "opacity-0" : "opacity-100"
          } transition-opacity duration-300`}
        >
          {uiState.component === "ConnectWallet" && (
            <ConnectWallet uiManager={uiState.params.uiManager} />
          )}

          {uiState.component === "ConfirmTx" && (
            <ConfirmTx
              requestParam={uiState.params.requestParam}
              uiManager={uiState.params.uiManager}
              account={uiState.account}
            />
          )}

          {uiState.component === "ConfirmAuthWit" && (
            <ConfirmAuthWit
              authWitnesses={uiState.params.authWitnesses}
              account={uiState.account!}
              uiManager={uiState.params.uiManager}
            />
          )}

          {uiState.component === "AddToken" && (
            <AddToken
              requestParam={uiState.params.requestParam}
              accountTokenService={uiState.params.accountTokenService}
              uiManager={uiState.params.uiManager}
            />
          )}

          {uiState.component === "Login" && (
            <div className="p-6 h-full">
              <Login handleLogin={handleLogin} />
            </div>
          )}
        </div>
      </main>

      {/* Footer - optional, could add version info, etc. */}
      <footer className="text-center py-2 text-xs text-gray-400 dark:text-gray-600 border-t border-gray-100 dark:border-gray-700">
        Powered by Aztec
      </footer>
    </div>
  )
}
