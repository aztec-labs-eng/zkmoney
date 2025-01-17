import { useEffect, useState } from "react"
import {
  RpcQueueRequest,
  rpcError,
  rpcResult,
  RpcService,
  ExtraParams,
  SimulateTxParams,
} from "src/backend"
import { popupAccountManager } from "src/backend/rpc/popupAccountManager"

export function WalletIFrame() {
  const [rpcService, setRpcService] = useState<RpcService | null>(null)
  const [currentRequest, setCurrentRequest] = useState<RpcQueueRequest | null>(null)
  const { accountStorage, kernelAccount, handleFetchSecretKey } = popupAccountManager()

  console.log("rpcService.queue.length:", rpcService?.queue.length)
  console.log("rpcService: ", rpcService)

  useEffect(() => {
    const rpcServiceInstance = new RpcService()
    setRpcService(rpcServiceInstance)

    return () => {
      rpcServiceInstance.destroy()
      setRpcService(null)
    }
  }, [accountStorage])

  useEffect(() => {
    if (!rpcService || !accountStorage) return

    // Handler for queue updates
    const handleQueueUpdate = async (queue: RpcQueueRequest[]) => {
      console.log("Queue updated:", queue)
      if (queue.length > 0) {
        const latestRequest = queue[queue.length - 1]
        setCurrentRequest(latestRequest)

        console.log("accountStorage: ", accountStorage)
        // check if acc exists
        const accLen = accountStorage.getAccounts().length
        if (accLen == 0) {
          console.log("no accounts found")
          // TODO: throws error
          return
        }

        switch (latestRequest.rpcRequest.method) {
          // case "aztec_simulateUnconstrained":
          case "aztec_call":
            setCurrentRequest(latestRequest)
            console.log("handleFetchSecretKey...")
            await handleFetchSecretKey()
            break
          default:
            console.warn(`Unsupported method: ${latestRequest.rpcRequest.method}`)
            break
        }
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

  useEffect(() => {
    const executeRequest = async () => {
      if (!rpcService || !currentRequest || !kernelAccount) return

      const method: string = currentRequest.rpcRequest.method
      const params = currentRequest.rpcRequest.params

      console.log("method: ", method)
      console.log("params: ", params)

      try {
        let extraParams: ExtraParams | null = null
        // TODO: can have switch for more methods
        if (method == "aztec_call") {
          extraParams = {
            account: kernelAccount,
          } as SimulateTxParams
        }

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

    executeRequest()
  }, [rpcService, currentRequest, kernelAccount])

  // const handleReject = async () => {
  //   console.log("handleReject...")
  //   if (!rpcService || !currentRequest) return

  //   const rpcErrorResult = rpcError(
  //     { id: currentRequest.rpcRequest.id },
  //     {
  //       code: -32000,
  //       message: "User rejected the request",
  //     },
  //   )

  //   rpcService.postMessage(
  //     { requestId: currentRequest.requestId, data: rpcErrorResult },
  //     currentRequest.requesterId,
  //     currentRequest.source,
  //   )

  //   console.log("removeFromQueue...: ", currentRequest.id)
  //   rpcService.removeFromQueue(currentRequest.id)
  // }

  return <div></div>
}
