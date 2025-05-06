import { useEffect, useState } from "react"
import { ExtraParams, ExtraSimulateTxParams, RpcQueueRequest } from "src/backend"
import { NotFound } from "src/components/NotFound"
import { useNetworkContext } from "src/contexts"
import { useAccount, useObsidionBridge } from "src/hooks"

// Since this component is not restricted by the same-origin policy,
// transport can just be done via postMessage..
// Should we even use bridge here?

export function Iframe() {
  const { pxe } = useNetworkContext()
  const { kernelAccount } = useAccount()
  const { bridge, obsidionRpcService, handleSendResponseToHost } = useObsidionBridge(false)
  const [iframeReady, setIframeReady] = useState(false)

  useEffect(() => {
    if (pxe && kernelAccount && obsidionRpcService && bridge && !iframeReady) {
      window.parent.postMessage({ type: "iframe_ready" }, "*")
      setIframeReady(true)
    }
  }, [pxe, kernelAccount, obsidionRpcService, bridge, iframeReady])

  useEffect(() => {
    if (!obsidionRpcService || !bridge || !kernelAccount || !pxe) return

    // Handler for queue updates
    const handleQueueUpdate = async (queue: RpcQueueRequest[]) => {
      console.log("Queue updated:", queue)

      if (queue.length === 0) {
        return
      }

      const latestRequest = queue[queue.length - 1]

      let extraParams: ExtraParams | null = null

      switch (latestRequest.rpcRequest.method) {
        // if method is aztec_call, ignore
        case "aztec_call":
          extraParams = {
            account: kernelAccount,
            pxe: pxe,
          } as ExtraSimulateTxParams
          break
        default:
          break
      }

      if (!extraParams) {
        throw new Error("extraParams is null")
      }

      try {
        const methodResult = await obsidionRpcService.executeMethod(
          latestRequest.rpcRequest.method,
          latestRequest.rpcRequest.params,
          extraParams,
        )

        console.log("methodResult: ", methodResult)

        // Get topic from requesterId
        const requestId = latestRequest.requestId as string
        console.log("requestId: ", requestId)
        await handleSendResponseToHost(bridge, requestId, methodResult)

        // Also resolve the promise
        latestRequest.promise.resolve(methodResult)
      } catch (error) {
        console.log("error: ", error)

        const message = error instanceof Error ? error.message : String(error)
        console.log("message: ", message)

        // Create error response
        const errorResponse = {
          code: -32000,
          message: message,
        }

        // Get topic and request ID
        const requestId = latestRequest.requestId as string

        // Send error response to app via the bridge
        try {
          await handleSendResponseToHost(bridge, requestId, {
            error: errorResponse,
          })
          console.log("Error response sent to app")
        } catch (sendError) {
          console.error("Failed to send error response:", sendError)
        }

        latestRequest.promise.reject(error)
      } finally {
        obsidionRpcService.removeFromQueue(latestRequest.requestId)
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
  }, [obsidionRpcService, bridge, kernelAccount, pxe])

  return <NotFound />
}
