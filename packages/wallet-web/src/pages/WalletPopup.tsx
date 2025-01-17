import { useEffect, useState } from "react"
import { obsidionLogoDark3 } from "src/assets"
import { RpcQueueRequest, rpcError, rpcResult, RpcService, ExtraParams } from "src/backend"
import { popupAccountManager } from "src/backend/rpc/popupAccountManager"
import { ConnectWallet, ConfirmTx, Login } from "src/components"

type ActiveComponent = "ConnectWallet" | "ConfirmTx" | "ConfirmSimulateTx" | "Login" | null

const LOCAL_STORAGE_KEY = "obsidion_popup_component"

export function WalletPopup() {
  const [rpcService, setRpcService] = useState<RpcService | null>(null)
  const [activeComponent, setActiveComponent] = useState<ActiveComponent>(() => {
    // Load from local storage on initial mount
    const stored = localStorage.getItem(LOCAL_STORAGE_KEY)
    console.log("stored activeComponent: ", stored)
    return stored ? (JSON.parse(stored) as ActiveComponent) : null
  })
  const [currentRequest, setCurrentRequest] = useState<RpcQueueRequest | null>(null)
  const { accountStorage, kernelAccount, handleSendSecretKey, handleFetchSecretKey } =
    popupAccountManager()

  console.log("currentRequest", currentRequest)
  console.log("rpcService.queue.length:", rpcService?.queue.length)
  console.log("rpcService: ", rpcService)
  console.log("activeComponent: ", activeComponent)

  useEffect(() => {
    const rpcServiceInstance = new RpcService()
    setRpcService(rpcServiceInstance)

    return () => {
      rpcServiceInstance.destroy()
      setRpcService(null)
    }
  }, [])

  useEffect(() => {
    if (!rpcService || !accountStorage) return

    // Handler for queue updates
    const handleQueueUpdate = async (queue: RpcQueueRequest[]) => {
      console.log("Queue updated:", queue)
      if (queue.length > 0) {
        const latestRequest = queue[queue.length - 1]
        setCurrentRequest(latestRequest)

        // check if acc exists
        const accLen = accountStorage.getAccounts().length
        if (accLen == 0) {
          saveActiveComponent("Login")
          return
        }

        switch (latestRequest.rpcRequest.method) {
          case "aztec_requestAccounts":
            saveActiveComponent("ConnectWallet")
            break
          case "aztec_sendTransaction":
            await handleFetchSecretKey()
            saveActiveComponent("ConfirmTx")
            break
          case "aztec_simulateTransaction":
            await handleFetchSecretKey()
            saveActiveComponent("ConfirmSimulateTx")
            break
          default:
            saveActiveComponent(null)
            break
        }
      } else {
        setCurrentRequest(null)
        saveActiveComponent(null)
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
  }, [rpcService, accountStorage])

  const handleLogin = async (secretKey: string) => {
    console.log("handleLogin...")
    await handleSendSecretKey(secretKey)
    saveActiveComponent("ConnectWallet")
  }

  const saveActiveComponent = (component: ActiveComponent) => {
    setActiveComponent(component)
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(component))
  }

  // 1 have generic param for extraParams handleConfirm, e.g. ReuqestAccountParam, SendTxParam, etc...
  // 2 create executeMethod param that takes a. accStorage, request, extraParams

  const handleConfirm = async (extraParams?: ExtraParams) => {
    if (!rpcService || !currentRequest) return

    const method: string = currentRequest.rpcRequest.method
    const params = currentRequest.rpcRequest.params

    console.log("method: ", method)
    console.log("params: ", params)

    // TODO: check if method is supported
    try {
      const methodResult = await rpcService.executeMethod(method, params, extraParams!)

      console.log("methodResult: ", methodResult)
      const result = rpcResult({ id: currentRequest.rpcRequest.id }, methodResult)

      console.log("message: ", {
        requestId: currentRequest.requestId,
        data: result,
      })

      // wait 60 seconds
      // await new Promise((resolve) => setTimeout(resolve, 60000))

      rpcService.postMessage(
        { requestId: currentRequest.requestId, data: result },
        currentRequest.requesterId, // This is the origin
        currentRequest.source,
      )
    } catch (error) {
      console.log("error: ", error)

      const message = error instanceof Error ? error.message : String(error)
      console.log("message: ", message)

      const rpcErrorResult = rpcError(
        { id: currentRequest.rpcRequest.id },
        {
          code: -32000,
          message,
        },
      )

      console.log("rpcErrorResult: ", rpcErrorResult)

      // Send error response back to the app
      rpcService.postMessage(
        { requestId: currentRequest.requestId, data: rpcErrorResult },
        currentRequest.requesterId,
        currentRequest.source,
      )

      currentRequest.promise.reject(error)
    } finally {
      rpcService.removeFromQueue(currentRequest.id)
    }
  }

  const handleReject = async () => {
    console.log("handleReject...")
    if (!rpcService || !currentRequest) return

    const rpcErrorResult = rpcError(
      { id: currentRequest.rpcRequest.id },
      {
        code: -32000,
        message: "User rejected the request",
      },
    )

    rpcService.postMessage(
      { requestId: currentRequest.requestId, data: rpcErrorResult },
      currentRequest.requesterId,
      currentRequest.source,
    )

    console.log("removeFromQueue...: ", currentRequest.id)
    rpcService.removeFromQueue(currentRequest.id)
  }

  return (
    <div className="min-h-[540px] relative bg-white dark:bg-gray-800 shadow-xl p-8">
      <div className="flex flex-col items-center space-y-6">
        <div className="flex items-center space-x-2">
          <img src={obsidionLogoDark3} alt="Obsidion Logo" className="md:hidden w-12 h-12" />
          <h1 className="text-4xl font-normal text-gray-800 dark:text-white">Obsidion Wallet</h1>
        </div>
        {activeComponent && currentRequest && (
          <>
            {activeComponent == "ConnectWallet" ? (
              <ConnectWallet
                currentRequest={currentRequest}
                accountStorage={accountStorage}
                onConfirm={handleConfirm}
                onReject={handleReject}
              />
            ) : activeComponent == "ConfirmTx" ? (
              <ConfirmTx
                params={currentRequest.rpcRequest.params}
                account={kernelAccount}
                onConfirm={handleConfirm}
                onReject={handleReject}
              />
            ) : activeComponent == "Login" ? (
              <Login handleLogin={handleLogin} />
            ) : null}
          </>
        )}
      </div>
    </div>
  )
}
