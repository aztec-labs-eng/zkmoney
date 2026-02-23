// import { useEffect, useState } from "react"
// import { type RpcRequestMap } from "@nemi-fi/wallet-sdk/internal"
// import { shortenAddress, TokenStorage, UIManager } from "@obsidion/front-core"
// import { Loader2, Check, AlertCircle, Coins } from "lucide-react"
// import { CopyIconButton } from "src/components"

// type AddTokenProps = {
//   requestParam: Parameters<RpcRequestMap["wallet_watchAssets"]>[0]
//   uiManager: UIManager
// }

// export function AddToken(params: AddTokenProps) {
//   const { requestParam, uiManager } = params
//   const addTokenParams = requestParam
//   const [isLoading, setIsLoading] = useState(false)
//   const [loadingMessage, setLoadingMessage] = useState<string | null>(null)
//   const [error, setError] = useState<string | null>(null)
//   const [existingTokens, setExistingTokens] = useState<string[]>([])

//   console.log("Add Asset popup")

//   // Check for already existing tokens
//   useEffect(() => {
//     const loadTokens = async () => {
//       const currentAccountTokens = await TokenStorage.get().getTokens()
//       const existingAddresses = currentAccountTokens.map((token) => token.address.toLowerCase())
//       setExistingTokens(existingAddresses)
//     }
//     loadTokens()
//   }, [])

//   // Check if any of the tokens being added already exist
//   const alreadyExistingTokens = addTokenParams.assets.filter((asset) =>
//     existingTokens.includes(asset.options.address.toLowerCase()),
//   )

//   const hasExistingTokens = alreadyExistingTokens.length > 0
//   const allTokensExist = alreadyExistingTokens.length === addTokenParams.assets.length

//   // TODO: eventually support some user inputs,
//   // like gas price/limit and payment token.
//   const handleConfirm = async () => {
//     try {
//       console.log("handleConfirm...")

//       await uiManager.confirm()
//       setIsLoading(true)
//       setLoadingMessage("Adding asset...")
//       // Simulated delay to show loading state
//       await new Promise((resolve) => setTimeout(resolve, 500))
//     } catch (error) {
//       console.error("Failed to add asset:", error)
//       setError("Failed to add asset. Please try again later.")
//       setIsLoading(false)
//     }
//   }

//   const handleReject = async () => {
//     try {
//       console.log("handleReject...")

//       await uiManager.reject()
//       setIsLoading(true)
//       setLoadingMessage(allTokensExist ? "Closing..." : "Cancelling...")
//       await new Promise((resolve) => setTimeout(resolve, 500))
//     } catch (error) {
//       console.error("Failed to reject asset addition:", error)
//     } finally {
//       setIsLoading(false)
//     }
//   }

//   return (
//     <div className="flex flex-col h-full">
//       <div className="flex-1 p-6">
//         <div className="flex items-center justify-between mb-4">
//           <h2 className="text-xl font-medium text-gray-800 dark:text-white">Add Asset</h2>
//         </div>

//         {!hasExistingTokens && (
//           <div className="bg-blue-50 dark:bg-blue-900/30 rounded-lg p-4 mb-6 flex items-center gap-3">
//             <AlertCircle className="w-5 h-5 text-blue-600 dark:text-blue-400 flex-shrink-0" />
//             <p className="text-sm text-blue-700 dark:text-blue-300">
//               An application is requesting to add an asset to your wallet
//             </p>
//           </div>
//         )}

//         {hasExistingTokens && (
//           <div className="bg-amber-50 dark:bg-amber-900/30 rounded-lg p-4 mb-6 flex items-center gap-3">
//             <AlertCircle className="w-5 h-5 text-amber-600 dark:text-amber-400 flex-shrink-0" />
//             <div className="text-sm text-amber-700 dark:text-amber-300">
//               {allTokensExist
//                 ? "All requested assets are already in your wallet. You can safely close this dialog."
//                 : "Some requested assets are already in your wallet and will not be added again."}
//             </div>
//           </div>
//         )}

//         <div className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg p-5 mb-6">
//           <div className="flex items-center gap-3 mb-4">
//             <div className="bg-purple-100 dark:bg-blue-900/50 p-2 rounded-full">
//               <Coins className="w-5 h-5 text-purple-600 dark:text-blue-400" />
//             </div>
//             <h3 className="text-lg font-medium text-gray-800 dark:text-white">Asset Details</h3>
//           </div>

//           <div className="space-y-4">
//             {addTokenParams.assets.map((asset, index) => (
//               <div key={index} className="space-y-3">
//                 {addTokenParams.assets.length > 1 && (
//                   <h4 className="text-md font-medium text-gray-700 dark:text-gray-300 pt-2 border-t border-gray-200 dark:border-gray-700">
//                     Asset {index + 1}
//                   </h4>
//                 )}

//                 <div className="grid grid-cols-2 gap-3">
//                   <div className="bg-gray-50 dark:bg-gray-900/50 p-3 rounded-md">
//                     <p className="text-xs text-gray-500 dark:text-gray-400 mb-1">Type</p>
//                     <p className="text-sm font-medium text-gray-800 dark:text-white">
//                       {asset.type}
//                     </p>
//                   </div>

//                   <div className="bg-gray-50 dark:bg-gray-900/50 p-3 rounded-md">
//                     <p className="text-xs text-gray-500 dark:text-gray-400 mb-1">Symbol</p>
//                     <p className="text-sm font-medium text-gray-800 dark:text-white">
//                       {asset.options.symbol}
//                     </p>
//                   </div>
//                 </div>

//                 <div className="bg-gray-50 dark:bg-gray-900/50 p-3 rounded-md">
//                   <p className="text-xs text-gray-500 dark:text-gray-400 mb-1">Name</p>
//                   <p className="text-sm font-medium text-gray-800 dark:text-white">
//                     {asset.options.name}
//                   </p>
//                 </div>

//                 <div className="bg-gray-50 dark:bg-gray-900/50 p-3 rounded-md">
//                   <div className="flex items-center justify-between">
//                     <p className="text-xs text-gray-500 dark:text-gray-400 mb-1">Address</p>
//                     <CopyIconButton text={asset.options.address} size={4} position="left" />
//                   </div>
//                   <p className="text-sm font-medium text-gray-800 dark:text-white break-all">
//                     {shortenAddress(asset.options.address)}
//                   </p>
//                   {existingTokens.includes(asset.options.address.toLowerCase()) && (
//                     <div className="mt-2 text-xs flex items-center text-amber-600 dark:text-amber-400">
//                       <Check className="w-3.5 h-3.5 mr-1" />
//                       Already in your wallet
//                     </div>
//                   )}
//                 </div>

//                 <div className="bg-gray-50 dark:bg-gray-900/50 p-3 rounded-md">
//                   <p className="text-xs text-gray-500 dark:text-gray-400 mb-1">Decimals</p>
//                   <p className="text-sm font-medium text-gray-800 dark:text-white">
//                     {asset.options.decimals}
//                   </p>
//                 </div>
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
//         {!isLoading && !loadingMessage ? (
//           <div className="flex justify-between gap-4">
//             <button
//               onClick={handleReject}
//               disabled={isLoading}
//               className="flex-1 py-3 text-base font-medium bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-700 rounded-lg transition-colors"
//             >
//               {allTokensExist ? "Close" : "Cancel"}
//             </button>
//             <button
//               onClick={handleConfirm}
//               disabled={isLoading || allTokensExist}
//               className={`flex-1 py-3 text-base font-medium rounded-lg transition-all ${
//                 !isLoading && !allTokensExist
//                   ? "bg-purple-600 dark:bg-blue-600 text-white hover:bg-purple-700 dark:hover:bg-blue-700"
//                   : "bg-purple-300 dark:bg-blue-800/50 text-white/80 cursor-not-allowed"
//               }`}
//             >
//               {allTokensExist ? "Already Added" : "Add Asset"}
//             </button>
//           </div>
//         ) : (
//           <div className="flex items-center justify-center gap-3 py-3">
//             <Loader2 className="w-5 h-5 animate-spin text-purple-500 dark:text-blue-500" />
//             <p className="text-base font-medium text-gray-700 dark:text-gray-300">
//               {loadingMessage}
//             </p>
//           </div>
//         )}
//       </div>
//     </div>
//   )
// }
