import { useEffect, useState } from "react"
import { obsidionLogoDark2, obsidionLogoLight2 } from "src/assets"
import { GlobeIcon } from "lucide-react"
import { PXEService } from "@aztec/pxe/client/lazy"
import { PXE } from "@aztec/aztec.js"
import {
  ExtraParams,
  AccountStorage,
  KernelAccountWalletWithKey,
  TokenService,
  popupAccountManager,
  RpcQueueRequest,
  ConnectionStorage,
} from "src/backend"
import { ConnectWallet, ConfirmTx, AddToken, ConfirmAuthWit } from "src/components"
import { useNetworkContext } from "src/contexts"
import {
  useObsidionBridge,
  POPUP_MESSAGE_TYPES,
  useBroadCastChannel,
  PopupMessage,
} from "src/hooks"
import { getWalletURL } from "src/utils"
import { assert } from "ts-essentials"

export function WalletPopup() {
  // const { pxe, aztecNode } = useNetworkContext()
  const { pxe, aztecNode } = useNetworkContext()
  const { handleGetAccount, fetchSecretKeyTimeout, pxeInitPromise } = popupAccountManager()
  const { sendMessage } = useBroadCastChannel()
  const {
    bridge,
    uiManager,
    uiState,
    setUiState,
    currentNetworkName,
    obsidionRpcService,
    handleSendResponseToHost,
    destroyAll,
  } = useObsidionBridge(true)
  const [initializationStatus, setInitializationStatus] = useState<
    "registering" | "initializing" | null
  >("initializing")

  console.log("uiState in WalletPopup: ", uiState)

  useEffect(() => {
    console.log("useEffect in WalletPopup: ", bridge, obsidionRpcService)

    // check if acc exists
    const accLen = AccountStorage.getAccounts().length
    if (accLen == 0) {
      setUiState({ component: "AccountNotFound" })
      return
    }

    if (!bridge) {
      console.log("bridge not found")
      return
    }

    if (!obsidionRpcService) {
      console.log("obsidionRpcService not found")
      return
    }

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

      let account: KernelAccountWalletWithKey
      let pxe: PXEService
      let extraParams = { uiManager } as ExtraParams // Initialize extraParams with uiManager

      let connectCall = false
      let watchAssetsCall = false
      switch (latestRequest.rpcRequest.method) {
        case "aztec_requestAccounts":
          console.log("aztec_requestAccounts")
          extraParams = {
            ...extraParams,
          }

          connectCall = true

          break
        case "aztec_sendTransaction":
          // handleGetAccount needs pxe. otherwise it throws
          // if (!pxe) {
          //   console.log("pxe not found")
          //   return
          // }

          // if (pxeInitPromise) {
          //   try {
          //     await pxeInitPromise
          //   } catch (error) {
          //     console.error("Failed to initialize PXE:", error)
          //     return
          //   }
          // }

          if (!pxeInitPromise) {
            console.log("pxeInitPromise not found")
            return
          }

          console.log("pxeInitPromise in handleQueueUpdate: ", pxeInitPromise)

          const ret = handleGetAccount(pxeInitPromise)
          console.log("ret in handleQueueUpdate: ", ret)
          if (ret === undefined) {
            console.log("ret not found")
            return
          }
          // account = ret.account
          // pxe = ret.pxe as PXEService
          // const currentPXE = useNetworkContext().pxe
          // assert(currentPXE, "PXE not found")

          extraParams = {
            ...extraParams,
            // pxe: pxe as PXEService,
            // pxe,
            // account,
            accountPromise: ret as Promise<{ pxe: PXE; account: KernelAccountWalletWithKey }>,
          }

          break
        case "wallet_watchAssets":
          // if (!pxe || !aztecNode) {
          //   console.log("pxe or aztecNode not found")
          //   return
          // }

          // if (!pxeInitPromise) {
          //   console.log("pxeInitPromise not found")
          //   return
          // }

          // // account = await handleGetAccount(pxeInitPromise)

          // extraParams = {
          //   ...extraParams,
          //   tokenService: new TokenService(pxe, aztecNode, account),
          // }

          watchAssetsCall = true
          break
        default:
          break
      }

      try {
        console.log("extraParams in handleQueueUpdate: ", extraParams)
        const methodResult = await obsidionRpcService.executeMethod(
          latestRequest.rpcRequest.method,
          latestRequest.rpcRequest.params,
          extraParams,
        )

        console.log("methodResult: ", methodResult)

        // Get topic from requesterId
        await handleSendResponseToHost(bridge, latestRequest.requestId as string, methodResult)

        // Also resolve the promise
        latestRequest.promise.resolve(methodResult)

        if (connectCall) {
          console.log("setting current connection id", bridge.connectionString)
          ConnectionStorage.setCurrentConnectionId(bridge.connectionString)
          sendMessage({
            from: "popup",
            type: POPUP_MESSAGE_TYPES.OBSIDION_LOAD_REQ,
            payload: null,
          } as PopupMessage)
        } else if (watchAssetsCall) {
          sendMessage({
            from: "popup",
            type: POPUP_MESSAGE_TYPES.OBSIDION_LOAD_ASSET_REQ,
            payload: null,
          } as PopupMessage)
        }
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
          await handleSendResponseToHost(bridge, latestRequest.requestId as string, {
            error: errorResponse,
          })
          console.log("Errorresponse sent to app")
        } catch (sendError) {
          console.error("Failed to send error response:", sendError)
        }

        latestRequest.promise.reject(error)

        if (connectCall) {
          ConnectionStorage.removeCurrentConnectionId()
          ConnectionStorage.removeConnectionState(bridge.connectionString)
        }
      } finally {
        obsidionRpcService.removeFromQueue(latestRequest.requestId)

        // wait 1.5 seconds before closing
        setTimeout(() => {
          window.close()
        }, 1500)
      }
    }

    // Subscribe to the 'queueUpdated' event
    obsidionRpcService.on("queueUpdated", handleQueueUpdate)

    // Initialize with the current queue state
    handleQueueUpdate(obsidionRpcService.queue)

    // Cleanup the event listener on unmount or when rpcService changes
    return () => {
      obsidionRpcService.off("queueUpdated", handleQueueUpdate)
    }
  }, [obsidionRpcService, bridge, uiManager, pxe, aztecNode, pxeInitPromise])

  const handleVisitObsidionApp = (destroyConnection: boolean = false) => {
    if (destroyConnection) {
      destroyAll()
    }
    const url = getWalletURL()
    // Open in a new tab, not in the popup
    window.open(url, "_blank", "noopener,noreferrer")
    setTimeout(() => {
      window.close()
    }, 1500)
  }

  // Add a new effect to listen for initialization status changes
  useEffect(() => {
    if (!uiManager) return

    const handleInitializationStatus = (status: "registering" | "initializing" | null) => {
      setInitializationStatus(status)
    }

    uiManager.on("initializationStatusChanged", handleInitializationStatus)
    return () => {
      uiManager.off("initializationStatusChanged", handleInitializationStatus)
    }
  }, [uiManager])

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
            {!fetchSecretKeyTimeout ? (
              <>
                <div className="w-16 h-16 mb-4 relative">
                  <div className="absolute inset-0 rounded-full border-4 border-purple-200 dark:border-blue-900"></div>
                  <div className="absolute inset-0 rounded-full border-4 border-t-purple-600 dark:border-t-blue-500 animate-spin"></div>
                </div>

                <p className="text-gray-600 dark:text-gray-400 text-lg">
                  Loading wallet on popup...
                </p>
              </>
            ) : (
              <p className="text-center text-gray-600 dark:text-gray-400 text-lg">
                Failed to restore account. <br /> Please open{" "}
                <a
                  href="#"
                  onClick={() => handleVisitObsidionApp()}
                  className="text-purple-600 dark:text-blue-500 cursor-pointer underline"
                >
                  main site
                </a>{" "}
                and try again
              </p>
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
              // account={uiState.account}
              component={uiState.component}
            />
          )}

          {uiState.component === "ConfirmAuthWit" && (
            <ConfirmAuthWit
              authWitnesses={uiState.params.authWitnesses}
              // account={uiState.account!}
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

          {uiState.component === "AccountNotFound" && (
            <div className="p-10 h-full flex flex-col items-center justify-center gap-4">
              <h2 className="text-2xl text-center font-normal text-gray-800 dark:text-white">
                No Account Found
              </h2>
              <p className="mt-5 text-gray-600 dark:text-gray-200">
                Visit{" "}
                <a
                  href="#"
                  onClick={() => handleVisitObsidionApp(true)}
                  className="text-purple-600 dark:text-blue-500 cursor-pointer underline"
                >
                  Obsidion App
                </a>{" "}
                to create an account
              </p>
            </div>
          )}
        </div>
      </main>
    </div>
  )
}
