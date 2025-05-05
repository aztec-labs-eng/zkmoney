import { useCallback, useEffect, useState } from "react"
import {
  ACCOUNT_STORAGE_KEY,
  ExtraParams,
  ExtraSimulateTxParams,
  RpcQueueRequest,
} from "src/backend"
import { NotFound } from "src/components/NotFound"
import { useNetworkContext } from "src/contexts"
import {
  POPUP_MESSAGE_TYPES,
  PopupMessage,
  useAccount,
  useBroadCastChannel,
  useObsidionBridge,
} from "src/hooks"

// Since this component is not restricted by the same-origin policy,
// transport can just be done via postMessage..
// Should we even use bridge here?

export function Iframe() {
  const { pxe, aztecNode } = useNetworkContext()
  const { kernelAccount, accountExists, masterSecretKey } = useAccount()
  const { bridge, obsidionRpcService, handleSendResponseToHost, loadBridge } =
    useObsidionBridge(false)
  const { validateEvent, channelRef } = useBroadCastChannel()
  const [iframeReady, setIframeReady] = useState(false)
  const [storageGranted, setStorageGranted] = useState(false)
  console.log("storageGrantedd: ", storageGranted)

  // 1. Define the Storage Access API helper:
  const ensureStorageAccess = useCallback(async () => {
    if (!document.hasStorageAccess) {
      console.warn("Storage Access API not supported")
      return
    }
    // if (await document.hasStorageAccess()) {
    //   console.log("Already have storage access")

    //   const data = localStorage.getItem(ACCOUNT_STORAGE_KEY)
    //   if (data) {
    //     const parsedData = JSON.parse(data)
    //     console.log("parsedData: ", parsedData)
    //   }
    //   setStorageGranted(true)
    //   return
    // }
    try {
      await document.requestStorageAccess()
      location.reload()
      console.log("Storage access granted!")
      const keys = [
        ACCOUNT_STORAGE_KEY,
        "obsidion_addresses",
        "obsidion_balances",
        "obsidion_tokens",
        "obsidion_emails",
      ]

      for (const key of keys) {
        const data = localStorage.getItem(key)
        if (data) {
          const parsedData = JSON.parse(data)
          console.log("parsedData: ", key, parsedData)
        }
      }

      setStorageGranted(true)
    } catch (err) {
      console.warn("Storage access denied or unavailable", err)
    }
  }, [])

  // 2. Hook it up to a user gesture: here we listen for the *first* click anywhere.
  useEffect(() => {
    if (storageGranted) return
    const onClick = async () => {
      await ensureStorageAccess()
      document.removeEventListener("click", onClick)
    }
    // document.addEventListener("click", onClick)
    // return () => document.removeEventListener("click", onClick)
    onClick()
  }, [ensureStorageAccess, storageGranted])

  useEffect(() => {
    if (pxe && aztecNode && kernelAccount && obsidionRpcService && bridge && !iframeReady) {
      window.parent.postMessage({ type: "iframe_ready" }, "*")
      setIframeReady(true)
    }
  }, [pxe, kernelAccount, obsidionRpcService, bridge, iframeReady])

  useEffect(() => {
    if (!obsidionRpcService || !bridge || !kernelAccount || !pxe || !aztecNode) return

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
            node: aztecNode,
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
  }, [obsidionRpcService, bridge, kernelAccount, pxe, aztecNode])

  useEffect(() => {
    const handleMessage = async (event: MessageEvent) => {
      console.log("Received event in useAccount: ", event)
      const isValid = await validateEvent(event)
      if (!isValid) {
        console.warn("Invalid message event in useAccount")
        return
      }

      const message: PopupMessage = event.data
      console.log("message in useAccount: ", message)

      // Handle specific message types
      switch (message.type) {
        case POPUP_MESSAGE_TYPES.OBSIDION_LOAD_BRIDGE_REQ:
          console.log("Received OBSIDION_LOAD_BRIDGE_REQ request")
          loadBridge()
          break

        // Handle other message types if necessary
        default:
          console.warn("Unhandled message type in BroadcastChannel:", message.type)
      }
    }
    channelRef.current?.addEventListener("message", handleMessage)

    // Cleanup function to remove the event listener
    return () => {
      channelRef.current?.removeEventListener("message", handleMessage)
    }
  }, [accountExists, masterSecretKey, kernelAccount, pxe])

  return <NotFound />
}
