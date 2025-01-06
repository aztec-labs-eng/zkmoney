import { useEffect, useState } from "react"
import { obsidionLogoDark3 } from "src/assets"
import { RpcQueueRequest, rpcError, rpcResult, RpcService, ExtraParams } from "src/backend"
import { popupAccountManager } from "src/backend/rpc/popupAccountManager"
import { ConnectWallet, ConfirmTx } from "src/components"
import { AddSessionKey } from "src/components/popups/AddSessionKey"
import { Login } from "src/components/popups/Login"

type ActiveComponent = "ConnectWallet" | "ConfirmTx" | "Login" | "AddSessionKey" | null

export function WalletPopup() {
  const [rpcService, setRpcService] = useState<RpcService | null>(null)
  const [activeComponent, setActiveComponent] = useState<ActiveComponent>(null)
  const [currentRequest, setCurrentRequest] = useState<RpcQueueRequest | null>(null)
  const { pxe, accountStorage, kernelAccount, handleSendSecretKey, handleFetchSecretKey } =
    popupAccountManager()

  console.log("currentRequest", currentRequest)
  console.log("rpcService.queue.length:", rpcService?.queue.length)
  console.log("rpcService: ", rpcService)
  console.log("activeComponent: ", activeComponent)

  useEffect(() => {
    const rpcServiceInstance = new RpcService(accountStorage)
    setRpcService(rpcServiceInstance)

    return () => {
      rpcServiceInstance.destroy()
      setRpcService(null)
    }
  }, [accountStorage])

  useEffect(() => {
    if (!rpcService) return

    // Handler for queue updates
    const handleQueueUpdate = async (queue: RpcQueueRequest[]) => {
      console.log("Queue updated:", queue)
      if (queue.length > 0) {
        const latestRequest = queue[queue.length - 1]
        setCurrentRequest(latestRequest)

        // check if acc exists
        const accLen = accountStorage.getAccounts().length
        if (accLen == 0) {
          setActiveComponent("Login")
          return
        }

        switch (latestRequest.rpcRequest.method) {
          case "aztec_requestAccounts":
            setActiveComponent("ConnectWallet")
            break
          case "aztec_sendTransaction":
            await handleFetchSecretKey()
            setActiveComponent("ConfirmTx")
            break
          case "aztec_add_session_key":
            setActiveComponent("AddSessionKey")
            await handleFetchSecretKey()
            break
          default:
            setActiveComponent(null)
            break
        }
      } else {
        setActiveComponent(null)
        setCurrentRequest(null)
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
  }, [rpcService])

  const handleLogin = async (secretKey: string) => {
    console.log("handleLogin...")
    await handleSendSecretKey(secretKey)
    setActiveComponent("ConnectWallet")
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

      rpcService.postMessage(
        { requestId: currentRequest.requestId, data: result },
        currentRequest.requesterId, // This is the origin
        currentRequest.source,
      )
    } catch (error) {
      console.log("error: ", error)

      // wait for 60 seconds
      await new Promise((resolve) => setTimeout(resolve, 60000))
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
            ) : activeComponent == "AddSessionKey" ? (
              <AddSessionKey
                params={currentRequest.rpcRequest.params}
                accountStorage={accountStorage}
                pxe={pxe}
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
