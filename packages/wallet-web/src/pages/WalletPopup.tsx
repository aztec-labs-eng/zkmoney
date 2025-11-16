// import { useEffect, useState } from "react"
// import { GlobeIcon } from "lucide-react"
// import {
//   obsidionLogoDark2,
//   obsidionLogoLight2,
//   ExtraParams,
//   AccountStorage,
//   RpcQueueRequest,
//   ConnectionStorage,
//   useObsidionBridge,
// } from "@obsidion/front-core"
// import { ObsidionAccountWithSecretKey } from "@obsidion/sdk"
// import { ConnectWallet, ConfirmTx, AddToken, ConfirmAuthWit, WarningModal } from "src/components"
// import { POPUP_MESSAGE_TYPES, useBroadCastChannel, PopupMessage, usePopupAccount } from "src/hooks"
// import { getWalletURL, isDefined } from "src/utils"
// import { PXE } from "@aztec/pxe/server"

// export function WalletPopup() {
//   const { handleGetAccount, fetchSecretKeyTimeout, pxeInitPromise } = usePopupAccount()
//   const { sendMessage } = useBroadCastChannel()
//   const {
//     bridges,
//     getBridge,
//     getConnectionForRequest,
//     uiManager,
//     uiState,
//     setUiState,
//     currentNetworkName,
//     obsidionRpcService,
//     error,
//     sendErrorWhenNoConnection,
//     handleSendResponseToHost,
//     destroyAll,
//   } = useObsidionBridge(true)

//   const [accountNotFoundInfo, setAccountNotFoundInfo] = useState<{
//     connectionString: string
//     connectionReqId: string
//   } | null>(null)
//   const [showWarningModal, setShowWarningModal] = useState(false)
//   const [warningModalResolver, setWarningModalResolver] = useState<
//     ((openObsidionApp: boolean) => void) | null
//   >(null)

//   useEffect(() => {
//     if (error) return
//     if (!isDefined(uiManager, "uiManager")) return
//     if (!isDefined(obsidionRpcService, "obsidionRpcService")) return
//     if (bridges.size === 0) {
//       console.log("No bridges found")
//       return
//     }

//     // Handler for queue updates
//     const handleQueueUpdate = async (queue: RpcQueueRequest[]) => {
//       console.log("Queue updated:", queue)

//       if (queue.length === 0) {
//         console.log("queue is empty")
//         return
//       }

//       const latestRequest = queue[queue.length - 1]

//       // Get the connection string for this request
//       const connectionString = getConnectionForRequest(latestRequest.requestId)
//       if (!connectionString) {
//         console.error("No connection found for request:", latestRequest.requestId)
//         obsidionRpcService.removeFromQueue(latestRequest.requestId)
//         return
//       }

//       const requestBridge = getBridge(connectionString)
//       if (!requestBridge) {
//         console.error("No bridge found for connection:", connectionString)
//         obsidionRpcService.removeFromQueue(latestRequest.requestId)
//         return
//       }

//       // check if acc exists
//       const accLen = (await AccountStorage.get().getAccounts()).length
//       if (accLen == 0) {
//         setAccountNotFoundInfo({
//           connectionString: connectionString,
//           connectionReqId: latestRequest.requestId,
//         })
//         setUiState({ component: "AccountNotFound" })
//         return
//       }

//       let extraParams = { uiManager } as ExtraParams // Initialize extraParams with uiManager

//       let connectCall = false
//       let watchAssetsCall = false
//       switch (latestRequest.rpcRequest.method) {
//         case "aztec_requestAccounts":
//           console.log("aztec_requestAccounts")
//           extraParams = {
//             ...extraParams,
//           }

//           connectCall = true

//           break
//         case "aztec_sendTransaction":
//           console.log("aztec_sendTransaction")
//           if (!pxeInitPromise) {
//             console.log("pxeInitPromise not found")
//             return
//           }

//           const accountPromise = handleGetAccount(pxeInitPromise)
//           if (!accountPromise) {
//             console.log("accountPromise not found")
//             return
//           }

//           extraParams = {
//             ...extraParams,
//             pxeInitPromise: pxeInitPromise as Promise<PXE>,
//             accountPromise: accountPromise as Promise<ObsidionAccountWithSecretKey>,
//           }

//           break
//         case "wallet_watchAssets":
//           console.log("wallet_watchAssets")
//           watchAssetsCall = true
//           break
//         default:
//           break
//       }

//       try {
//         const methodResult = await obsidionRpcService.executeMethod(
//           latestRequest.rpcRequest.method,
//           latestRequest.rpcRequest.params,
//           extraParams,
//         )

//         if (connectCall) {
//           // Create promise that will be resolved when warning modal is confirmed
//           const warningModalPromise = new Promise<boolean>((resolve) => {
//             setWarningModalResolver(() => resolve)
//           })

//           // Show warning modal
//           setShowWarningModal(true)

//           // Wait for warning modal confirmation
//           await warningModalPromise

//           // Send response to the correct connection AFTER modal confirmation
//           const responseSent = await handleSendResponseToHost(
//             connectionString,
//             latestRequest.requestId as string,
//             methodResult,
//           )
//           if (!responseSent) {
//             throw new Error(
//               `Failed to send response - no bridge found for connection: ${connectionString}`,
//             )
//           }

//           // Also resolve the promise
//           latestRequest.promise.resolve(methodResult)

//           // Remove from queue after successful processing
//           obsidionRpcService.removeFromQueue(latestRequest.requestId)

//           // Close window after delay
//           setTimeout(() => {
//             window.close()
//           }, 1500)

//           return // Exit early for connect calls
//         }

//         // Send response to the correct connection (for non-connect calls)
//         const responseSent = await handleSendResponseToHost(
//           connectionString,
//           latestRequest.requestId as string,
//           methodResult,
//         )
//         if (!responseSent) {
//           throw new Error(
//             `Failed to send response - no bridge found for connection: ${connectionString}`,
//           )
//         }

//         // Also resolve the promise
//         latestRequest.promise.resolve(methodResult)

//         if (watchAssetsCall) {
//           sendMessage({
//             from: "popup",
//             type: POPUP_MESSAGE_TYPES.OBSIDION_LOAD_ASSET_REQ,
//             payload: null,
//           } as PopupMessage)
//         }

//         // Remove from queue after successful processing
//         obsidionRpcService.removeFromQueue(latestRequest.requestId)

//         // Close window after a short delay (unless it's a connect call which is handled by the modal)
//         if (!connectCall) {
//           setTimeout(() => {
//             window.close()
//           }, 1500)
//         }
//       } catch (error) {
//         console.log("error: ", error)

//         const message = error instanceof Error ? error.message : String(error)
//         console.log("mesage: ", message)

//         // Create error response
//         const errorResponse = {
//           code: -32000,
//           message: message,
//         }

//         // Send error response to app via the bridge
//         try {
//           await handleSendResponseToHost(connectionString, latestRequest.requestId as string, {
//             error: errorResponse,
//           })
//         } catch (sendError) {
//           console.error("Failed to send error response:", sendError)
//         }

//         latestRequest.promise.reject(error)

//         if (connectCall) {
//           await ConnectionStorage.get().removeConnectionState(connectionString)
//         }

//         // Remove from queue and close window on error
//         obsidionRpcService.removeFromQueue(latestRequest.requestId)
//         setTimeout(() => {
//           window.close()
//         }, 1500)
//       }
//     }

//     // Subscribe to the 'queueUpdated' event
//     obsidionRpcService.on("queueUpdated", handleQueueUpdate)

//     // Cleanup the event listener on unmount or when rpcService changes
//     return () => {
//       obsidionRpcService.off("queueUpdated", handleQueueUpdate)
//     }
//   }, [obsidionRpcService, bridges, uiManager, pxeInitPromise, error])

//   const handleVisitObsidionApp = async (destroyConnection: boolean = false) => {
//     if (
//       accountNotFoundInfo &&
//       accountNotFoundInfo.connectionString &&
//       accountNotFoundInfo.connectionReqId
//     ) {
//       const responseSent = await handleSendResponseToHost(
//         accountNotFoundInfo.connectionString,
//         accountNotFoundInfo.connectionReqId,
//         {
//           error: {
//             code: -32000,
//             message: "Connection failed. Please try again.",
//           },
//         },
//       )
//       if (!responseSent) {
//         console.error(
//           "Failed to send account not found error - no bridge found for connection:",
//           accountNotFoundInfo.connectionString,
//         )
//       }
//     }
//     if (destroyConnection) {
//       destroyAll()
//     }
//     const url = getWalletURL()
//     // Open in a new tab, not in the popup
//     window.open(url, "_blank", "noopener,noreferrer")

//     setTimeout(() => {
//       window.close()
//     }, 1500)
//   }

//   const handleWarningConfirm = async (openObsidionApp: boolean = false) => {
//     try {
//       // Only open the Obsidion app if user chose to open it
//       if (openObsidionApp) {
//         const url = getWalletURL()
//         // Open wallet as new tab in a new window
//         const walletWindow = window.open(url, "_blank", "")

//         // Ensure the current window keeps focus
//         if (walletWindow) {
//           walletWindow.blur()
//         }
//         window.focus()

//         // Wait a moment for the app to start loading
//         await new Promise((resolve) => setTimeout(resolve, 3000))
//       } else {
//         // Send the bridge request
//         sendMessage({
//           from: "popup",
//           type: POPUP_MESSAGE_TYPES.OBSIDION_LOAD_BRIDGE_REQ,
//           payload: null,
//         } as PopupMessage)

//         await new Promise((resolve) => setTimeout(resolve, 1000))
//       }

//       // Resolve the promise first
//       if (warningModalResolver) {
//         warningModalResolver(openObsidionApp)
//         setWarningModalResolver(null)
//       }

//       // Close the modal
//       setShowWarningModal(false)
//     } catch (error) {
//       console.error("Failed to handle warning confirmation:", error)

//       // Resolve the promise even on error
//       if (warningModalResolver) {
//         warningModalResolver(false)
//         setWarningModalResolver(null)
//       }

//       setShowWarningModal(false)

//       // Close the window even on error
//       setTimeout(() => {
//         window.close()
//       }, 1500)
//     }
//   }

//   const handleNoConnection = async () => {
//     console.log("handleNoConnection")
//     await sendErrorWhenNoConnection("Connection failed. Please try again.")
//     // wait 1.5 seconds before closing
//     setTimeout(() => {
//       window.close()
//     }, 1500)
//   }

//   return (
//     <div className="w-full min-h-[100svh] h-full flex flex-col overflow-hidden bg-gradient-to-br from-white to-gray-50 dark:from-gray-900 dark:to-gray-800 shadow-2xl">
//       {/* Header - always visible */}
//       <header className="flex items-center pt-3 pb-3 px-6 border-b border-gray-100 dark:border-gray-700">
//         <div className="flex items-center gap-3">
//           <img src={obsidionLogoDark2} alt="Obsidion Logo" className="h-7 hidden dark:block" />
//           <img src={obsidionLogoLight2} alt="Obsidion Logo" className="h-7 dark:hidden" />
//         </div>
//         {/* Network indicator */}
//         <div className="ml-auto flex items-center">
//           <div className="px-3 py-2 rounded-md text-xs font-medium bg-purple-100 dark:bg-blue-900 text-purple-800 dark:text-blue-200 flex items-center gap-1.5">
//             <GlobeIcon size={14} />
//             {currentNetworkName}
//           </div>
//         </div>
//       </header>

//       {/* Main content area */}
//       <main className="relative flex-1 h-full overflow-hidden">
//         {/* Loading state */}
//         {uiState.component === null && (
//           <div className="absolute inset-0 flex flex-col items-center justify-center bg-white/80 dark:bg-gray-900/80 backdrop-blur-sm">
//             {!fetchSecretKeyTimeout ? (
//               <>
//                 {error ? (
//                   <div className="flex flex-col items-center justify-center gap-4">
//                     <p className="text-gray-600 dark:text-gray-400 text-center text-lg">
//                       <strong className="text-xl">{error}</strong>
//                     </p>

//                     <p className="text-gray-600 dark:text-gray-400 text-center text-sm">
//                       Please try reconnecting
//                     </p>
//                     <button
//                       onClick={() => handleNoConnection()}
//                       className="text-gray-600 dark:text-gray-200 text-center text-sm bg-purple-600 dark:bg-blue-500 text-white px-4 py-2 rounded-md hover:bg-purple-700 dark:hover:bg-blue-600 transition-colors"
//                     >
//                       Close
//                     </button>
//                   </div>
//                 ) : (
//                   <>
//                     <div className="w-16 h-16 mb-4 relative">
//                       <div className="absolute inset-0 rounded-full border-4 border-purple-200 dark:border-blue-900"></div>
//                       <div className="absolute inset-0 rounded-full border-4 border-t-purple-600 dark:border-t-blue-500 animate-spin"></div>
//                     </div>
//                     <p className="text-gray-600 dark:text-gray-400 text-lg">
//                       Loading wallet on popup...
//                     </p>
//                   </>
//                 )}
//               </>
//             ) : (
//               <p className="text-center text-gray-600 dark:text-gray-400 text-lg">
//                 Failed to restore account. <br /> You may need to open{" "}
//                 <a
//                   href="#"
//                   onClick={() => handleVisitObsidionApp()}
//                   className="text-purple-600 dark:text-blue-500 cursor-pointer underline"
//                 >
//                   main site
//                 </a>{" "}
//                 and try again
//               </p>
//             )}
//           </div>
//         )}

//         {/* Component rendering */}
//         <div
//           className={`h-full ${
//             uiState.component === null ? "opacity-0" : "opacity-100"
//           } transition-opacity duration-300 mb-20`}
//         >
//           {uiState.component === "ConnectWallet" && (
//             <ConnectWallet uiManager={uiState.params.uiManager} />
//           )}

//           {(uiState.component === "ConfirmTx" || uiState.component === "SignTx") && (
//             <ConfirmTx
//               requestParam={uiState.params.requestParam}
//               uiManager={uiState.params.uiManager}
//               component={uiState.component}
//             />
//           )}

//           {uiState.component === "ConfirmAuthWit" && (
//             <ConfirmAuthWit
//               authWitnesses={uiState.params.authWitnesses}
//               uiManager={uiState.params.uiManager}
//             />
//           )}

//           {uiState.component === "AddToken" && (
//             <AddToken
//               requestParam={uiState.params.requestParam}
//               uiManager={uiState.params.uiManager}
//             />
//           )}

//           {uiState.component === "AccountNotFound" && (
//             <div className="p-10 h-full flex flex-col items-center justify-center gap-4">
//               <h2 className="text-2xl text-center font-normal text-gray-800 dark:text-white">
//                 No Account Found
//               </h2>
//               <p className="mt-5 text-gray-600 dark:text-gray-200">
//                 Visit{" "}
//                 <a
//                   href="#"
//                   onClick={() => handleVisitObsidionApp(true)}
//                   className="text-purple-600 dark:text-blue-500 cursor-pointer underline"
//                 >
//                   Obsidion App
//                 </a>{" "}
//                 to create an account
//               </p>
//             </div>
//           )}
//         </div>
//       </main>

//       {/* Warning Modal */}
//       <WarningModal isOpen={showWarningModal} onConfirm={handleWarningConfirm} />
//     </div>
//   )
// }
