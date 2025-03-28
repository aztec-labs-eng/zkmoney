import { useEffect, useState } from "react"
import { obsidionLogoDark2, obsidionLogoLight2 } from "src/assets"
import { GlobeIcon } from "lucide-react"
import {
  RpcQueueRequest,
  ExtraParams,
  AccountStorage,
  KernelAccountWalletWithKey,
  TokenService,
  NetworkStorage,
  popupAccountManager,
  UIState,
  UIManager,
  ObsidionBridgeService,
} from "src/backend"
import { ConnectWallet, ConfirmTx, Login, AddToken, ConfirmAuthWit } from "src/components"
import { useNetworkContext } from "src/contexts"
import { PXEService } from "@aztec/pxe/client/lazy"

export function WalletPopup() {
  const { pxe } = useNetworkContext()
  const { handleGetAccount, handleSendSecretKey } = popupAccountManager()
  const [rpcService, setRpcService] = useState<ObsidionBridgeService | undefined>(undefined)

  const [uiState, setUiState] = useState<UIState>({ component: null })
  const [uiManager, setUiManager] = useState<UIManager | undefined>(undefined)
  const [currentNetworkName, setCurrentNetworkName] = useState<string>("")

  useEffect(() => {
    if (!uiManager) return

    const rpcService = new ObsidionBridgeService(true, uiManager)
    setRpcService(rpcService)
  }, [uiManager])

  useEffect(() => {
    setUiManager(new UIManager())
    const network = NetworkStorage.getNetworkSync()
    if (network) {
      const networkName = network.type.charAt(0).toUpperCase() + network.type.slice(1)
      setCurrentNetworkName(networkName)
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
    console.log("useEffect in WalletPopup: ", rpcService)
    if (!rpcService) return

    // Handler for queue updates
    const handleQueueUpdate = async (queue: RpcQueueRequest[]) => {
      console.log("Queue updated:", queue)

      if (!uiManager) {
        console.log("uiManager not found")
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
          console.log("aztec_requestAccounts")
          extraParams = {
            ...extraParams,
          }

          break
        case "aztec_sendTransaction":
          // handleGetAccount needs pxe. otherwise it throws
          if (!pxe) {
            console.log("pxe not found")
            return
          }
          account = await handleGetAccount()

          extraParams = {
            ...extraParams,
            pxe: pxe as PXEService,
            account: account,
          }

          break
        case "wallet_watchAssets":
          if (!pxe) {
            console.log("pxe not found")
            return
          }

          account = await handleGetAccount()

          extraParams = {
            ...extraParams,
            tokenService: new TokenService(pxe, account),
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

        // Get topic from requesterId
        await rpcService.sendResponseToHost(latestRequest.requestId as string, methodResult)

        // Also resolve the promise
        latestRequest.promise.resolve(methodResult)
      } catch (error) {
        console.log("error: ", error)

        const message = error instanceof Error ? error.message : String(error)
        console.log("mesage: ", message)

        // Create error response
        const errorResponse = {
          code: -32000,
          message: message,
        }

        // Send error response to app via the bridge
        try {
          await rpcService.sendResponseToHost(latestRequest.requestId as string, {
            error: errorResponse,
          })
          console.log("Errorresponse sent to app")
        } catch (sendError) {
          console.error("Failed to send error response:", sendError)
        }

        latestRequest.promise.reject(error)
      } finally {
        rpcService.removeFromQueue(latestRequest.requestId)

        if (latestRequest.rpcRequest.method === "aztec_requestAccounts") {
          const connectionUrl = rpcService.getConnectionUrl()
          if (connectionUrl) {
            localStorage.setItem("obsidion-connection-url", connectionUrl)
          }
        }
        // wait 1.5 seconds before closing
        setTimeout(() => {
          window.close()
        }, 1500)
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
  }, [rpcService, uiManager, pxe])
  // }, [rpcService, wcService, reownUri, uiManager])

  const handleLogin = async (secretKey: string) => {
    console.log("handleLogin...")
    await handleSendSecretKey(secretKey)
    setUiState({ component: "ConnectWallet" })
  }

  const handleClose = async () => {
    if (!rpcService) return
    const len = rpcService.queue.length

    if (len === 0) {
      window.close()
      return
    }

    const request = rpcService.queue[len - 1]

    try {
      await rpcService.sendResponseToHost(request.requestId as string, {
        error: {
          code: -32000,
          message: "Popup closed",
        },
      })
      console.log("Errorresponse sent to app")
    } catch (sendError) {
      console.error("Failed to send error response:", sendError)
    }

    if (request.promise) {
      request.promise.reject(new Error("Popup closed"))
    }

    window.close()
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
            <GlobeIcon size={14} />
            {currentNetworkName}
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
            <p className="text-gray-600 dark:text-gray-400 text-lg">
              Initializing wallet on popup...
            </p>
            {rpcService && (
              <button
                onClick={handleClose}
                className="text-sm mt-6 px-4 py-2 bg-gray-800 text-gray-300 rounded-md hover:bg-gray-700 transition-colors"
              >
                Close
              </button>
            )}
          </div>
        )}

        {/* Component rendering */}
        <div
          className={`h-full ${
            uiState.component === null ? "opacity-0" : "opacity-100"
          } transition-opacity duration-300 mb-20`}
        >
          {uiState.component === "ConnectWallet" && (
            <ConnectWallet uiManager={uiState.params.uiManager} />
          )}

          {(uiState.component === "ConfirmTx" || uiState.component === "SignTx") && (
            <ConfirmTx
              requestParam={uiState.params.requestParam}
              uiManager={uiState.params.uiManager}
              account={uiState.account}
              component={uiState.component}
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
              tokenService={uiState.params.tokenService}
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
    </div>
  )
}
