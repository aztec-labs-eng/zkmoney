import { useEffect, useState } from "react"
import { obsidionLogoDark3 } from "src/assets"
import {
  RpcQueueRequest,
  rpcError,
  rpcResult,
  ExtraParams,
  AccountStorage,
  KernelAccountWalletWithKey,
  AccountTokenService,
} from "src/backend"
import { popupAccountManager } from "src/backend/rpc/popupAccountManager"
import { UIState } from "src/backend/rpc/popupUIManager"
import { UIManager } from "src/backend/rpc/popupUIManager"
import { ConnectWallet, ConfirmTx, Login, AddToken } from "src/components"
import { ConfirmAuthWit } from "src/components/popups/ConfirmAuthWit"
import { useWC } from "src/hooks/useWC"

export function WalletPopup() {
  const { pxe, handleGetAccount, handleSendSecretKey } = popupAccountManager()
  const { rpcService, wcService, sendWCLoadReq, reownUri } = useWC()

  const [uiState, setUiState] = useState<UIState>({ component: null })
  const [uiManager, setUiManager] = useState<UIManager | undefined>(undefined)

  useEffect(() => {
    setUiManager(new UIManager())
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
          const accountTokenService = new AccountTokenService(pxe, account)
          extraParams = {
            ...extraParams,
            accountTokenService: accountTokenService,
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
    <div className="min-h-[540px] relative bg-white dark:bg-gray-800 shadow-xl p-8">
      <div className="flex flex-col items-center space-y-6">
        <div className="flex items-center space-x-2">
          <img src={obsidionLogoDark3} alt="Obsidion Logo" className="md:hidden w-12 h-12" />
          <h1 className="text-4xl font-normal text-gray-800 dark:text-white">Obsidion Wallet</h1>
        </div>
        {uiState.component === "ConnectWallet" && (
          <ConnectWallet uiManager={uiState.params.uiManager} />
        )}
        {uiState.component === "ConfirmTx" && (
          <ConfirmTx
            requestParam={uiState.params.requestParam}
            uiManager={uiState.params.uiManager}
            account={uiState.account!}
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
        {uiState.component === "Login" && <Login handleLogin={handleLogin} />}
        {uiState.component === null && (
          <div className="absolute inset-0 flex items-center justify-center">
            <div className="animate-spin rounded-full h-20 w-20 border-b-2 border-purple-200 dark:border-blue-500" />
          </div>
        )}
      </div>
    </div>
  )
}
