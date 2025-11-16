// import { SerializedFunctionCall } from "@nemi-fi/wallet-sdk/internal"
// import { UIManager, shortenAddress } from "@obsidion/front-core"
// import { CopyIconButton } from "src/components"
// import {
//   ChevronUp,
//   Loader2,
//   ChevronDown,
//   X,
//   AlertCircle,
//   FileText,
//   ShieldCheck,
// } from "lucide-react"
// import { useState } from "react"

// type ConfirmAuthWitProps = {
//   authWitnesses: {
//     caller: string
//     action: SerializedFunctionCall
//   }[]
//   uiManager: UIManager
// }

// export function ConfirmAuthWit({ authWitnesses, uiManager }: ConfirmAuthWitProps) {
//   const [expandedWitnesses, setExpandedWitnesses] = useState<Set<number>>(new Set())
//   const [collapsedSections, setCollapsedSections] = useState<Set<number>>(new Set())

//   const toggleWitness = (witnessIndex: number) => {
//     setExpandedWitnesses((prev) => {
//       const newSet = new Set(prev)
//       if (newSet.has(witnessIndex)) {
//         newSet.delete(witnessIndex)
//       } else {
//         newSet.add(witnessIndex)
//       }
//       return newSet
//     })
//   }

//   const toggleSection = (witnessIndex: number) => {
//     setCollapsedSections((prev) => {
//       const newSet = new Set(prev)
//       if (newSet.has(witnessIndex)) {
//         newSet.delete(witnessIndex)
//       } else {
//         newSet.add(witnessIndex)
//       }
//       return newSet
//     })
//   }

//   const [isLoading, setIsLoading] = useState(false)
//   const [isLoadingReject, setIsLoadingReject] = useState(false)
//   const [error, setError] = useState<string | null>(null)

//   const handleConfirm = async () => {
//     try {
//       console.log("handleConfirm...")
//       setIsLoading(true)
//       await uiManager.confirm()
//     } catch (error) {
//       console.error("Auth witness confirmation failed:", error)
//       setError(error instanceof Error ? error.message : "Unknown error occurred")
//       setIsLoading(false)
//     }
//   }

//   const handleReject = async () => {
//     try {
//       console.log("handleReject...")
//       setIsLoadingReject(true)
//       await uiManager.reject()
//     } catch (error) {
//       console.error("Auth witness rejection failed:", error)
//     }
//   }

//   return (
//     <div className="flex flex-col h-full">
//       <div className="flex-1 p-6 overflow-auto">
//         <div className="flex items-center justify-between mb-4">
//           <h2 className="text-xl font-medium text-gray-800 dark:text-white">
//             Confirm Authentication
//           </h2>
//         </div>

//         <div className="bg-blue-50 dark:bg-blue-900/30 rounded-lg p-4 mb-6 flex items-center gap-3">
//           <ShieldCheck className="w-5 h-5 text-blue-600 dark:text-blue-400 flex-shrink-0" />
//           <p className="text-sm text-blue-700 dark:text-blue-300">
//             {authWitnesses.length > 1
//               ? "Multiple authorization witnesses requested"
//               : "An authorization witness is requested"}
//           </p>
//         </div>

//         <div className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg p-5 mb-6">
//           <div className="flex items-center gap-3 mb-4">
//             <div className="bg-purple-100 dark:bg-blue-900/50 p-2 rounded-full">
//               <FileText className="w-5 h-5 text-purple-600 dark:text-blue-400" />
//             </div>
//             <h3 className="text-lg font-medium text-gray-800 dark:text-white">
//               Authentication Details
//             </h3>
//           </div>

//           <div className="space-y-6">
//             {authWitnesses.map((authWitness, witnessIndex) => (
//               <div key={witnessIndex} className="space-y-4">
//                 {authWitnesses.length > 1 ? (
//                   <div className="flex items-center justify-between">
//                     <div className="flex items-center">
//                       <div className="bg-purple-100 dark:bg-blue-900/30 w-6 h-6 rounded-full flex items-center justify-center text-xs font-medium text-purple-800 dark:text-blue-300 mr-2">
//                         {witnessIndex + 1}
//                       </div>
//                       <h4 className="text-md font-medium text-gray-700 dark:text-gray-300">
//                         Witness {witnessIndex + 1} of {authWitnesses.length}
//                       </h4>
//                     </div>
//                     <button
//                       onClick={() => toggleSection(witnessIndex)}
//                       className="flex items-center gap-1 text-xs text-purple-600 dark:text-blue-400 hover:underline"
//                     >
//                       {collapsedSections.has(witnessIndex) ? "Expand" : "Collapse"}
//                       {collapsedSections.has(witnessIndex) ? (
//                         <ChevronDown size={14} className="text-purple-600 dark:text-blue-400" />
//                       ) : (
//                         <ChevronUp size={14} className="text-purple-600 dark:text-blue-400" />
//                       )}
//                     </button>
//                   </div>
//                 ) : (
//                   <div className="flex items-center justify-between">
//                     <h4 className="text-md font-medium text-gray-700 dark:text-gray-300">
//                       Authentication Witness
//                     </h4>
//                     <button
//                       onClick={() => toggleSection(witnessIndex)}
//                       className="flex items-center gap-1 text-xs text-purple-600 dark:text-blue-400 hover:underline"
//                     >
//                       {collapsedSections.has(witnessIndex) ? "Expand" : "Collapse"}
//                       {collapsedSections.has(witnessIndex) ? (
//                         <ChevronDown size={14} className="text-purple-600 dark:text-blue-400" />
//                       ) : (
//                         <ChevronUp size={14} className="text-purple-600 dark:text-blue-400" />
//                       )}
//                     </button>
//                   </div>
//                 )}

//                 {!collapsedSections.has(witnessIndex) && (
//                   <div className="space-y-3">
//                     <div className="bg-gray-50 dark:bg-gray-900/50 p-4 rounded-md">
//                       <div className="flex items-center justify-between">
//                         <p className="text-xs text-gray-500 dark:text-gray-400 mb-1">Caller</p>
//                         <CopyIconButton text={authWitness.caller} size={4} position="left" />
//                       </div>
//                       <p className="text-sm font-medium text-gray-800 dark:text-white">
//                         {shortenAddress(authWitness.caller)}
//                       </p>
//                     </div>

//                     <div className="bg-gray-50 dark:bg-gray-900/50 p-4 rounded-md">
//                       <div className="flex items-center justify-between">
//                         <p className="text-xs text-gray-500 dark:text-gray-400 mb-1">Contract</p>
//                         <CopyIconButton text={authWitness.action.to} size={4} position="left" />
//                       </div>
//                       <p className="text-sm font-medium text-gray-800 dark:text-white">
//                         {shortenAddress(authWitness.action.to)}
//                       </p>
//                     </div>

//                     <div className="bg-gray-50 dark:bg-gray-900/50 p-4 rounded-md">
//                       <p className="text-xs text-gray-500 dark:text-gray-400 mb-1">Selector</p>
//                       <p className="text-sm font-medium text-gray-800 dark:text-white">
//                         {authWitness.action.selector}
//                       </p>
//                     </div>

//                     <div className="bg-gray-50 dark:bg-gray-900/50 p-4 rounded-md">
//                       <div className="flex items-center justify-between">
//                         <p className="text-xs text-gray-500 dark:text-gray-400">Arguments</p>
//                         <button
//                           onClick={() => toggleWitness(witnessIndex)}
//                           className="flex items-center gap-1 text-xs text-purple-600 dark:text-blue-400 hover:underline"
//                         >
//                           {expandedWitnesses.has(witnessIndex) ? "Hide" : "Show"} details
//                           {expandedWitnesses.has(witnessIndex) ? (
//                             <ChevronUp size={14} className="text-purple-600 dark:text-blue-400" />
//                           ) : (
//                             <ChevronDown size={14} className="text-purple-600 dark:text-blue-400" />
//                           )}
//                         </button>
//                       </div>

//                       {expandedWitnesses.has(witnessIndex) &&
//                         authWitness.action.args.length > 0 && (
//                           <div className="mt-3 space-y-2 border-t border-gray-200 dark:border-gray-700 pt-3">
//                             {authWitness.action.args.map((arg, argIndex) => {
//                               const isShorten =
//                                 (typeof arg === "string" && arg.startsWith("0x")) ||
//                                 (typeof arg === "number" && arg > 100000000)
//                               return (
//                                 <div key={argIndex} className="flex items-center justify-between">
//                                   <p className="text-xs text-gray-600 dark:text-gray-300">
//                                     Arg {argIndex + 1}:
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

//                       {expandedWitnesses.has(witnessIndex) &&
//                         authWitness.action.args.length === 0 && (
//                           <div className="mt-3 border-t border-gray-200 dark:border-gray-700 pt-3">
//                             <p className="text-xs text-gray-500 dark:text-gray-400">No arguments</p>
//                           </div>
//                         )}
//                     </div>
//                   </div>
//                 )}

//                 {authWitnesses.length > 1 && witnessIndex < authWitnesses.length - 1 && (
//                   <div className="border-t border-gray-200 dark:border-gray-700 my-4"></div>
//                 )}
//               </div>
//             ))}
//           </div>
//         </div>

//         {error && (
//           <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg p-4 mb-6 flex items-center gap-3">
//             <AlertCircle className="w-5 h-5 text-red-600 dark:text-red-400 flex-shrink-0" />
//             <p className="text-sm text-red-700 dark:text-red-300">{error}</p>
//           </div>
//         )}
//       </div>

//       <div className="border-t border-gray-200 dark:border-gray-700 p-6 fixed bottom-0 left-0 right-0 bg-white dark:bg-gray-900">
//         {!isLoading && !isLoadingReject ? (
//           <div className="flex justify-between gap-4">
//             <button
//               onClick={handleReject}
//               disabled={isLoading}
//               className="flex-1 py-3 text-base font-medium bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-700 rounded-lg transition-colors"
//             >
//               Reject
//             </button>
//             <button
//               onClick={handleConfirm}
//               disabled={isLoading}
//               className={`flex-1 py-3 text-base font-medium rounded-lg transition-all ${
//                 !isLoading
//                   ? "bg-purple-600 dark:bg-blue-600 text-white hover:bg-purple-700 dark:hover:bg-blue-700"
//                   : "bg-purple-300 dark:bg-blue-800/50 text-white/80 cursor-not-allowed"
//               }`}
//             >
//               Authenticate
//             </button>
//           </div>
//         ) : isLoading ? (
//           <div className="flex items-center justify-center gap-3 py-3">
//             <Loader2 className="w-5 h-5 animate-spin text-purple-500 dark:text-blue-500" />
//             <p className="text-base font-medium text-gray-700 dark:text-gray-300">
//               Generating Authentication Witness...
//             </p>
//           </div>
//         ) : isLoadingReject ? (
//           <div className="flex items-center justify-center gap-3 py-3">
//             <Loader2 className="w-5 h-5 animate-spin text-purple-500 dark:text-blue-500" />
//             <p className="text-base font-medium text-gray-700 dark:text-gray-300">
//               Rejecting Authentication...
//             </p>
//           </div>
//         ) : null}
//       </div>
//     </div>
//   )
// }
