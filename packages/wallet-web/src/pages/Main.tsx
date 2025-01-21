import { useEffect, useState } from "react"
import {
  NavBar,
  Header,
  DappExplorer,
  AddressBook,
  Settings,
  AssetDetails,
  Transactions,
  Home,
  Footer,
  UnlockWithPasskey,
} from "src/components"
import { useAccountContext, useAssetContext, useUIConfigContext } from "src/contexts"
import cn from "classnames"
import { useWC } from "src/hooks/useWC"

export function Main() {
  const { showWebAuthnModal, kernelAccount } = useAccountContext()
  const { selectedAsset, saveSelectedAsset } = useAssetContext()
  const { isHeaderOpen, isDarkMode, selectedAction, selectedPage, updateSelectedAction } =
    useUIConfigContext()
  const [isSidebarOpen, setIsSidebarOpen] = useState(true)

  // useEffect(() => {
  //   console.log("calling getWeb3Wallet...")

  //   const checkSessionRequest = async () => {
  //     if (!wcService || !rpcService || !kernelAccount) return
  //     const wc = await wcService.getWeb3Wallet()

  //     console.log("wc: ", wc)
  //     console.log("wc.getActiveSessions(): ", wc.getActiveSessions())

  //     wc.on("session_request", async (request) => {
  //       console.log(
  //         "session_request",
  //         request.id,
  //         request.params.request.method,
  //         request.params.request.params,
  //         request,
  //       )
  //       const method = request.params.request.method
  //       const params = request.params.request.params

  //       console.log("method: ", method)
  //       console.log("params: ", params)

  //       try {
  //         let extraParams: ExtraParams | null = null
  //         if (method == "aztec_call") {
  //           extraParams = {
  //             account: kernelAccount,
  //           } as SimulateTxParams
  //         }

  //         const methodResult = await rpcService.executeMethod(method, params, extraParams!)
  //         const result = rpcResult({ id: request.id }, methodResult)

  //         await wc.respondSessionRequest(wcResponse(request, result))
  //         // eslint-disable-next-line @typescript-eslint/no-explicit-any
  //       } catch (error: any) {
  //         await wc.respondSessionRequest(
  //           wcResponse(request, {
  //             id: request.id,
  //             jsonrpc: "2.0",
  //             error: {
  //               code: -32000,
  //               message: String(error?.message),
  //             },
  //           }),
  //         )
  //         return
  //       }
  //     })

  //     wc.on("session_request_expire", async (request) => {
  //       console.log("session_request_expire", request)
  //     })
  //   }
  //   checkSessionRequest()
  // }, [wcService, rpcService, kernelAccount])

  // useEffect(() => {
  //   if (!wcService || !rpcService || !kernelAccount) return
  //   console.log("calling getWeb3Wallet...")

  //   const checkSessionRequest = async () => {
  // wcService &&
  //   wcService.getWeb3Wallet().then(async (wc) => {
  //     console.log("wc: ", wc)
  //     console.log("wc.getActiveSessions(): ", wc.getActiveSessions())

  // const handleSessionRequest = async () => {
  // wc.on("session_request", async (request) => {
  //   console.log(
  //     "session_request",
  //     request.id,
  //     request.params.request.method,
  //     request.params.request.params,
  //     request,
  //   )
  //   const method = request.params.request.method
  //   const params = request.params.request.params

  //   console.log("method: ", method)
  //   console.log("params: ", params)

  //   try {
  //     let extraParams: ExtraParams | null = null
  //     if (method == "aztec_call") {
  //       extraParams = {
  //         account: kernelAccount,
  //       } as SimulateTxParams
  //     }

  //     const methodResult = await rpcService!.executeMethod(method, params, extraParams!)
  //     const result = rpcResult({ id: request.id }, methodResult)

  //     await wc.respondSessionRequest(wcResponse(request, result))
  //     // eslint-disable-next-line @typescript-eslint/no-explicit-any
  //   } catch (error: any) {
  //     await wc.respondSessionRequest(
  //       wcResponse(request, {
  //         id: request.id,
  //         jsonrpc: "2.0",
  //         error: {
  //           code: -32000,
  //           message: String(error?.message),
  //         },
  //       }),
  //     )
  //     return
  //   }
  // })
  //}

  // try {
  //   await handleSessionRequest()
  //   // eslint-disable-next-line @typescript-eslint/no-explicit-any
  // } catch (error: any) {
  //   // Sui.toast.error(String(error?.message))
  //   throw error
  // }

  // wc.on("session_request_expire", async (request) => {
  //   console.log("session_request_expire", request)
  // })
  // })

  //   checkSessionRequest()
  // }, [wcService, rpcService, kernelAccount])

  // useEffect(() => {
  //   if (!rpcService || !kernelAccount) return

  //   // Handler for queue updates
  //   const handleQueueUpdate = async (queue: RpcQueueRequest[]) => {
  //     console.log("Queue updated:", queue)
  //     if (queue.length > 0) {
  //       const latestRequest = queue[queue.length - 1]

  //       const method: string = latestRequest.rpcRequest.method
  //       const params = latestRequest.rpcRequest.params

  //       console.log("method: ", method)
  //       console.log("params: ", params)

  //       let extraParams: ExtraParams | null = null
  //       // TODO: can have switch for more methods
  //       if (method == "aztec_call") {
  //         extraParams = {
  //           account: kernelAccount,
  //         } as SimulateTxParams
  //       }

  //       const methodResult = await rpcService.executeMethod(method, params, extraParams!)

  //       console.log("methodResult: ", methodResult)
  //       const result = rpcResult({ id: latestRequest.rpcRequest.id }, methodResult)

  //       console.log("result: ", result)

  //       rpcService.removeFromQueue(latestRequest.id)

  //       switch (latestRequest.rpcRequest.method) {
  //         case "aztec_call":
  //           break
  //         default:
  //           console.warn(`Unsupported method: ${latestRequest.rpcRequest.method}`)
  //           break
  //       }
  //     }
  //   }

  //   // Subscribe to the 'queueUpdated' event
  //   rpcService.on("queueUpdated", handleQueueUpdate)

  //   // Initialize with the current queue state
  //   handleQueueUpdate(rpcService.queue)

  //   // Cleanup the event listener on unmount or when rpcService changes
  //   return () => {
  //     rpcService.off("queueUpdated", handleQueueUpdate)
  //   }
  // }, [rpcService])

  return (
    <div className="flex min-h-screen bg-gray-50 dark:bg-gray-800">
      <UnlockWithPasskey opened={showWebAuthnModal} />
      {/* Nav bar at left side */}
      <NavBar
        isSidebarOpen={isSidebarOpen}
        setIsSidebarOpen={setIsSidebarOpen}
        saveSelectedAsset={saveSelectedAsset}
      />
      {/* Main Content */}
      <div
        className={cn(
          "flex-1 flex flex-col",
          isDarkMode ? "bg-gradient-to-tr from-[#0c0c0c] to-[#191919]" : "bg-primary/5",
        )}
      >
        {/* Header */}
        {isHeaderOpen === true && (
          <Header isSidebarOpen={isSidebarOpen} setIsSidebarOpen={setIsSidebarOpen} />
        )}
        <div className="flex flex-col h-full">
          {/* <div className="flex items-center space-x-2 mx-2">
            <text className="bg-blue-500 text-white m-2 px-4 py-2 rounded-md">Connect</text>
            <textarea
              className="w-full h-10 p-2 border border-gray-300 rounded-md"
              value={inputValue}
              onChange={(e) => setInputValue(e.target.value)}
            ></textarea>
          </div> */}
          {/* Content */}

          {!selectedPage && <Home />}
          {selectedPage === "transactions" && <Transactions />}
          {selectedPage === "apps" && <DappExplorer />}
          {selectedPage === "addressbook" && <AddressBook />}
          {selectedPage === "settings" && <Settings />}
        </div>
        <Footer isDarkMode={isDarkMode} />

        {(selectedAsset || selectedAction === "receive") && (
          <>
            <div
              className="fixed inset-0 bg-black bg-opacity-25 transition-opacity"
              onClick={() => {
                saveSelectedAsset(undefined)
                updateSelectedAction(undefined)
              }}
            />
            <AssetDetails
              onClose={() => {
                saveSelectedAsset(undefined)
                updateSelectedAction(undefined)
              }}
            />
          </>
        )}
      </div>
    </div>
  )
}
