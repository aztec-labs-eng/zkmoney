import { useEffect } from "react"
import { useState } from "react"
import { RpcRequestMap } from "src/backend"
import { rpcError, RpcQueueRequest, rpcResult, RpcService } from "src/backend/rpc/RpcService"
import { SessionKeyService } from "src/backend/services/SessionKeyService"
import { useAccountContext, useConfigContext } from "src/contexts"
import { getSessionKeyModule } from "src/utils/sessionKeyModule"

// 1. lookup address in localstorage or deploy
// 2. lookup existing sessions from local storage / on-chain
// 3. if 2 exists, make event listner active.

export function useSessionKey() {
  const { pxe } = useConfigContext()
  const { kernelAccount, accountStorage } = useAccountContext()
  const [rpcService, setRpcService] = useState<RpcService | null>(null)
  // const [sessionKeyService, setSessionKeyService] = useState<SessionKeyService | null>(null)

  useEffect(() => {
    const rpcServiceInstance = new RpcService(accountStorage)
    setRpcService(rpcServiceInstance)

    return () => {
      rpcServiceInstance.destroy()
      setRpcService(null)
    }
  }, [accountStorage])

  // useEffect(() => {
  //   const initSessionKeyService = async () => {
  //     if (sessionKeyService || !kernelAccount || !accountStorage || !pxe) return
  //     try {
  //       const sessionKeyModule = await getSessionKeyModule(pxe)
  //       if (!sessionKeyModule) return
  //       const _sessionKeyService = new SessionKeyService(
  //         sessionKeyModule,
  //         kernelAccount.getAddress().toString(),
  //       )
  //       await _sessionKeyService.initialize()
  //       setSessionKeyService(_sessionKeyService)
  //     } catch (error) {
  //       console.error("Error initializing session key service", error)
  //     }
  //   }
  //   initSessionKeyService()
  // }, [sessionKeyService, kernelAccount, accountStorage, pxe])

  useEffect(() => {
    // if (!rpcService || !sessionKeyService || !kernelAccount) return
    if (!rpcService || !kernelAccount) return
    console.log("handleQueueUpdate in useSessionKey....")

    // Handler for queue updates
    const handleQueueUpdate = async (queue: RpcQueueRequest[]) => {
      console.log("Queue updated:", queue)
      if (queue.length === 0) return

      const latestRequest = queue[queue.length - 1]

      // check if acc exists
      const accLen = accountStorage.getAccounts().length
      if (accLen == 0) {
        return
      }

      if (latestRequest.rpcRequest.method !== "aztec_sendSessionKeyTransaction") return

      const [params] = latestRequest.rpcRequest.params as Parameters<
        RpcRequestMap["aztec_sendSessionKeyTransaction"]
      >

      console.log("params: ", params)
      console.log("params.call: ", params.call)

      // const sessionKeyAuthenticator = await sessionKeyService.getSessionKeyAuthenticator(
      //   params.sessionId,
      // )
      // console.log("sessionKeyAuthenticator: ", sessionKeyAuthenticator)
      // if (!sessionKeyAuthenticator) return
      // console.log("1")
      // await kernelAccount.switchAuthenticator(sessionKeyAuthenticator)

      console.log("2")

      // TODO: support aztec_remove_session_key
      try {
        const methodResult = await rpcService.executeMethod(
          "aztec_sendSessionKeyTransaction",
          params,
          {
            account: kernelAccount,
            sessionId: params.sessionId,
            pxe: pxe,
          },
        )
        console.log("methodResult: ", methodResult)
        const result = rpcResult({ id: latestRequest.rpcRequest.id }, methodResult)

        console.log("result: ", result)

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
    // }, [rpcService, sessionKeyService, kernelAccount, accountStorage, pxe])
  }, [rpcService, kernelAccount, pxe])

  return { rpcService }
}
