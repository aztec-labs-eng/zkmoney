// import { useEffect, useState } from "react"
// import { ChevronUp, Loader2, ChevronDown, AlertCircle, FileText, Info } from "lucide-react"
// import { type RpcRequestMap } from "@nemi-fi/wallet-sdk/internal"
// import { LoadingStatus, UIManager, shortenAddress } from "@obsidion/front-core"
// import { CopyIconButton } from "src/components"
// import numeral from "numeral"

// type ConfirmTxProps = {
//   requestParam: Parameters<RpcRequestMap["aztec_sendTransaction"]>[0]
//   uiManager: UIManager
//   component: "ConfirmTx" | "SignTx"
// }

// export function ConfirmTx(params: ConfirmTxProps) {
//   const { requestParam, uiManager, component } = params
//   const sendTxParams = requestParam
//   const [expandedCalls, setExpandedCalls] = useState<Set<number>>(new Set())
//   const [collapsedSections, setCollapsedSections] = useState<Set<number>>(new Set())
//   const [isLoading, setIsLoading] = useState(false)
//   const [error, setError] = useState<string | null>(null)
//   const [fees, setFees] = useState<string | null>(null)
//   const [autoSend, setAutoSend] = useState(false)
//   const [showAutoSendTooltip, setShowAutoSendTooltip] = useState(false)

//   const [loadingStatus, setLoadingStatus] = useState<LoadingStatus>(null)

//   const toggleCall = (callIndex: number) => {
//     setExpandedCalls((prev) => {
//       const newSet = new Set(prev)
//       if (newSet.has(callIndex)) {
//         newSet.delete(callIndex)
//       } else {
//         newSet.add(callIndex)
//       }
//       return newSet
//     })
//   }

//   const toggleSection = (callIndex: number) => {
//     setCollapsedSections((prev) => {
//       const newSet = new Set(prev)
//       if (newSet.has(callIndex)) {
//         newSet.delete(callIndex)
//       } else {
//         newSet.add(callIndex)
//       }
//       return newSet
//     })
//   }

//   useEffect(() => {
//     setIsLoading(false)
//   }, [component])

//   const handleSign = async () => {
//     try {
//       console.log("handleSign...")
//       console.log("autoSend:", autoSend)
//       setError(null)
//       await uiManager.confirm({ autoSend })
//       setIsLoading(true)

//       uiManager.on("feesEstimated", ({ daFees, l2Fees }: { daFees: number; l2Fees: number }) => {
//         const fees = BigInt(daFees) + BigInt(l2Fees)
//         setFees(fees.toString())
//       })
//     } catch (error) {
//       console.error("Transaction signing/proving failed:", error)
//       setError(error instanceof Error ? error.message : "Failed to sign and prove transaction")
//     }
//   }

//   const handleConfirm = async () => {
//     try {
//       console.log("handleConfirm...")
//       await uiManager.confirm()
//       setIsLoading(true)
//     } catch (error) {
//       console.error("Transaction confirmation failed:", error)
//       setError(error instanceof Error ? error.message : "Unknown error occurred")
//       setIsLoading(false)
//     }
//   }

//   const handleReject = async () => {
//     try {
//       console.log("handleReject...")
//       await uiManager.updateLoadingStatus("rejecting")
//       setIsLoading(true)
//       uiManager.reject()
//     } catch (error) {
//       console.error("Transaction rejection failed:", error)
//     }
//   }

//   useEffect(() => {
//     const handleLoadingStatus = (status: LoadingStatus) => {
//       setLoadingStatus(status)
//     }

//     uiManager.on("loadingStatusChanged", handleLoadingStatus)
//     return () => {
//       uiManager.off("loadingStatusChanged", handleLoadingStatus)
//     }
//   }, [uiManager])

//   // Update the loading message based on status and current step
//   const loadingMessage =
//     loadingStatus === "proving"
//       ? "Proving Transaction..."
//       : loadingStatus === "sending"
//       ? "Sending Transaction..."
//       : loadingStatus === "simulating"
//       ? "Simulating Transaction..."
//       : loadingStatus === "signing"
//       ? "Signing Transaction..."
//       : loadingStatus === "rejecting"
//       ? "Rejecting Transaction..."
//       : loadingStatus === "registering"
//       ? "Registering Contracts..."
//       : loadingStatus === "loading"
//       ? "Starting signing process..."
//       : "Processing Transaction..."

//   // Determine if we're in the signing phase (signing, simulating, proving) or the sending phase
//   const isSigningPhase = component === "SignTx"
//   const isSendingPhase = component === "ConfirmTx"

//   // Determine step title
//   const stepTitle = isSigningPhase ? "Sign Transaction" : "Confirm Transaction"

//   return (
//     <div className="flex flex-col h-full">
//       <div className="flex-1 p-6 overflow-auto">
//         <div className="flex items-center justify-between mb-4">
//           <h2 className="text-xl font-medium text-gray-800 dark:text-white">{stepTitle}</h2>
//         </div>

//         {isSigningPhase && !error && (
//           <div className="bg-blue-50 dark:bg-blue-900/30 rounded-lg p-4 mb-6 flex items-center gap-3">
//             <AlertCircle className="w-5 h-5 text-blue-600 dark:text-blue-400 flex-shrink-0" />
//             <p className="text-sm text-blue-700 dark:text-blue-300">
//               The transaction won't be sent yet. You'll see the estimated fee after this is done.
//             </p>
//           </div>
//         )}

//         {isSendingPhase && !error && (
//           <div className="bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 rounded-lg p-4 mb-6 flex items-center gap-3">
//             <AlertCircle className="w-5 h-5 text-green-600 dark:text-green-400 flex-shrink-0" />
//             <p className="text-sm text-green-700 dark:text-green-300">
//               The transaction is ready. Check the fees at the bottom and click confirm to submit it
//               to the network.
//             </p>
//           </div>
//         )}

//         {error && (
//           <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg p-4 mb-6">
//             <div className="flex items-center gap-3 mb-3">
//               <AlertCircle className="w-5 h-5 text-red-600 dark:text-red-400 flex-shrink-0" />
//               <p className="text-sm text-red-700 dark:text-red-300">{error}</p>
//             </div>
//           </div>
//         )}

//         <div className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg p-5 mb-6">
//           <div className="flex items-center gap-3 mb-4">
//             <div className="bg-purple-100 dark:bg-blue-900/50 p-2 rounded-full">
//               <FileText className="w-5 h-5 text-purple-600 dark:text-blue-400" />
//             </div>
//             <h3 className="text-lg font-medium text-gray-800 dark:text-white">
//               Transaction Details
//             </h3>
//           </div>

//           <div className="space-y-4">
//             <div className="bg-gray-50 dark:bg-gray-900/50 p-4 rounded-md">
//               <div className="flex items-center justify-between">
//                 <p className="text-xs text-gray-500 dark:text-gray-400 mb-1">From</p>
//                 <CopyIconButton text={sendTxParams.from} size={4} position="left" />
//               </div>
//               <p className="text-sm font-medium text-gray-800 dark:text-white">
//                 {shortenAddress(sendTxParams.from)}
//               </p>
//             </div>

//             <div className="space-y-6">
//               {sendTxParams.calls.map((call, callIndex) => (
//                 <div key={callIndex} className="space-y-4">
//                   {sendTxParams.calls.length > 1 ? (
//                     <div className="flex items-center justify-between">
//                       <div className="flex items-center">
//                         <div className="bg-purple-100 dark:bg-blue-900/30 w-6 h-6 rounded-full flex items-center justify-center text-xs font-medium text-purple-800 dark:text-blue-300 mr-2">
//                           {callIndex + 1}
//                         </div>
//                         <h4 className="text-md font-medium text-gray-700 dark:text-gray-300">
//                           Call {callIndex + 1} of {sendTxParams.calls.length}
//                         </h4>
//                       </div>
//                       <button
//                         onClick={() => toggleSection(callIndex)}
//                         className="flex items-center gap-1 text-xs text-purple-600 dark:text-blue-400 hover:underline"
//                       >
//                         {collapsedSections.has(callIndex) ? "Expand" : "Collapse"}
//                         {collapsedSections.has(callIndex) ? (
//                           <ChevronDown size={14} className="text-purple-600 dark:text-blue-400" />
//                         ) : (
//                           <ChevronUp size={14} className="text-purple-600 dark:text-blue-400" />
//                         )}
//                       </button>
//                     </div>
//                   ) : null}

//                   {!collapsedSections.has(callIndex) && (
//                     <div className="space-y-4">
//                       <div className="bg-gray-50 dark:bg-gray-900/50 p-4 rounded-md">
//                         <div className="flex items-center justify-between">
//                           <p className="text-xs text-gray-500 dark:text-gray-400 mb-1">
//                             To (Contract)
//                           </p>
//                           <CopyIconButton text={call.to} size={4} position="left" />
//                         </div>
//                         <p className="text-sm font-medium text-gray-800 dark:text-white">
//                           {shortenAddress(call.to)}
//                         </p>
//                       </div>

//                       <div className="bg-gray-50 dark:bg-gray-900/50 p-4 rounded-md">
//                         <p className="text-xs text-gray-500 dark:text-gray-400 mb-1">Selector</p>
//                         <div className="flex items-center gap-2">
//                           <p className="text-sm font-medium text-gray-800 dark:text-white">
//                             {call.selector}
//                           </p>
//                         </div>
//                       </div>

//                       <div className="bg-gray-50 dark:bg-gray-900/50 p-4 rounded-md">
//                         <div className="flex items-center justify-between">
//                           <p className="text-xs text-gray-500 dark:text-gray-400">Arguments</p>
//                           <button
//                             onClick={() => toggleCall(callIndex)}
//                             className="flex items-center gap-1 text-xs text-purple-600 dark:text-blue-400 hover:underline"
//                           >
//                             {expandedCalls.has(callIndex) ? "Hide" : "Show"} details
//                             {expandedCalls.has(callIndex) ? (
//                               <ChevronUp size={14} className="text-purple-600 dark:text-blue-400" />
//                             ) : (
//                               <ChevronDown
//                                 size={14}
//                                 className="text-purple-600 dark:text-blue-400"
//                               />
//                             )}
//                           </button>
//                         </div>

//                         {expandedCalls.has(callIndex) && call.args.length > 0 && (
//                           <div className="mt-3 space-y-2 border-t border-gray-200 dark:border-gray-700 pt-3">
//                             {call.args.map((arg, index) => {
//                               const isShorten =
//                                 (typeof arg === "string" && arg.startsWith("0x")) ||
//                                 (typeof arg === "number" && arg > 100000000)
//                               return (
//                                 <div key={index} className="flex items-center justify-between">
//                                   <p className="text-xs text-gray-600 dark:text-gray-300">
//                                     Arg {index + 1}:
//                                   </p>
//                                   <div className="flex items-center gap-2">
//                                     <p className="text-xs text-gray-800 dark:text-gray-200 font-mono">
//                                       {isShorten ? shortenAddress(arg) : String(arg)}
//                                     </p>
//                                     {isShorten && (
//                                       <CopyIconButton text={String(arg)} size={3} position="left" />
//                                     )}
//                                   </div>
//                                 </div>
//                               )
//                             })}
//                           </div>
//                         )}

//                         {expandedCalls.has(callIndex) && call.args.length === 0 && (
//                           <div className="mt-3 border-t border-gray-200 dark:border-gray-700 pt-3">
//                             <p className="text-xs text-gray-500 dark:text-gray-400">No arguments</p>
//                           </div>
//                         )}
//                       </div>
//                     </div>
//                   )}
//                   {sendTxParams.calls.length > 1 && (
//                     <div className="border-t border-gray-200 dark:border-gray-700 my-4"></div>
//                   )}
//                 </div>
//               ))}
//             </div>

//             {fees && (
//               <div className="bg-gray-50 dark:bg-gray-900/50 p-4 rounded-md">
//                 <p className="text-xs text-gray-500 dark:text-gray-400 mb-1">Network Fee</p>
//                 <p className="text-sm font-medium text-gray-800 dark:text-white">
//                   {fees ?? numeral(fees).format("0,0.000000")}{" "}
//                   <span className="text-xs text-gray-500 dark:text-gray-400">FEE</span>
//                 </p>
//               </div>
//             )}
//           </div>
//         </div>
//       </div>

//       <div className="border-t border-gray-200 dark:border-gray-700 p-4 fixed bottom-0 left-0 right-0 bg-white dark:bg-gray-900">
//         {isLoading ? (
//           <div className="flex flex-col gap-2 text-center items-center justify-center h-[52px]">
//             <div className="flex items-center justify-center gap-3">
//               <Loader2 className="w-5 h-5 animate-spin text-purple-500 dark:text-blue-500" />
//               <p className="text-base font-medium text-gray-700 dark:text-gray-300">
//                 {loadingMessage}
//               </p>
//             </div>
//             {loadingStatus === "proving" && (
//               <span className="text-xs text-gray-500 dark:text-gray-400">
//                 Doing some privacy magic things (This may take a few minutes)
//               </span>
//             )}
//           </div>
//         ) : (
//           <div className="space-y-4">
//             {/* Auto-send toggle - only show in SignTx phase */}
//             {isSigningPhase && (
//               <div className="flex items-center justify-center gap-3">
//                 <label className="flex items-center gap-2 cursor-pointer">
//                   <input
//                     type="checkbox"
//                     checked={autoSend}
//                     onChange={(e) => setAutoSend(e.target.checked)}
//                     className="w-4 h-4 text-purple-600 dark:text-blue-500 bg-gray-100 dark:bg-gray-700 border-gray-300 dark:border-gray-600 rounded focus:ring-purple-500 dark:focus:ring-blue-500 focus:ring-2"
//                   />
//                   <span className="text-sm font-medium text-gray-700 dark:text-gray-300">
//                     Auto-send transaction
//                   </span>
//                 </label>
//                 <div className="relative -mb-1">
//                   <button
//                     onMouseEnter={() => setShowAutoSendTooltip(true)}
//                     onMouseLeave={() => setShowAutoSendTooltip(false)}
//                     className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300"
//                   >
//                     <Info size={16} />
//                   </button>
//                   {showAutoSendTooltip && (
//                     <div className="absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 w-64 p-3 bg-gray-900 dark:bg-gray-700 text-white text-xs rounded-lg shadow-lg z-10">
//                       <div className="absolute top-full left-1/2 transform -translate-x-1/2 w-0 h-0 border-l-4 border-r-4 border-t-4 border-transparent border-t-gray-900 dark:border-t-gray-700"></div>
//                       When enabled, the transaction will be sent automatically after proving
//                       completes. You won't need to manually confirm again.
//                     </div>
//                   )}
//                 </div>
//               </div>
//             )}

//             <div className="flex justify-between gap-4">
//               <button
//                 onClick={handleReject}
//                 disabled={isLoading}
//                 className="flex-1 py-3 text-base font-medium bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-700 rounded-lg transition-colors"
//               >
//                 Reject
//               </button>
//               {isSigningPhase ? (
//                 <button
//                   onClick={handleSign}
//                   disabled={isLoading}
//                   className={`flex-1 py-3 text-base font-medium rounded-lg transition-all ${
//                     !isLoading
//                       ? "bg-purple-600 dark:bg-blue-600 text-white hover:bg-purple-700 dark:hover:bg-blue-700"
//                       : "bg-purple-300 dark:bg-blue-800/50 text-white/80 cursor-not-allowed"
//                   }`}
//                 >
//                   Sign & Prove
//                 </button>
//               ) : (
//                 <button
//                   onClick={handleConfirm}
//                   disabled={isLoading}
//                   className={`flex-1 py-3 text-base font-medium rounded-lg transition-all ${
//                     !isLoading
//                       ? "bg-purple-600 dark:bg-blue-600 text-white hover:bg-purple-700 dark:hover:bg-blue-700"
//                       : "bg-purple-300 dark:bg-blue-800/50 text-white/80 cursor-not-allowed"
//                   }`}
//                 >
//                   Send Transaction
//                 </button>
//               )}
//             </div>
//           </div>
//         )}
//       </div>
//     </div>
//   )
// }
