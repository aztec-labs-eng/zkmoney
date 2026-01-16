// import { useEffect, useState } from "react"
// import { CheckCircle2, Loader2, Shield } from "lucide-react"
// import {
//   AccountStorage,
//   UIManager,
//   compAddrToAztecAddrStr,
//   shortenAddressSm,
// } from "@obsidion/front-core"
// import { POPUP_MESSAGE_TYPES, PopupMessage, useBroadCastChannel } from "src/hooks"

// type ConnectWalletProps = {
//   uiManager: UIManager
// }

// // TODO: load after clicking close button

// export function ConnectWallet({ uiManager }: ConnectWalletProps) {
//   const { sendMessage } = useBroadCastChannel()
//   const [selectedIndex, setSelectedIndex] = useState<number | undefined>(undefined)
//   console.log("selectedIndex in ConnectWallet: ", selectedIndex)
//   const [accounts, setAccounts] = useState<
//     | {
//         id: number
//         address: string
//         name: string
//       }[]
//     | null
//   >(null)
//   const [isLoading, setIsLoading] = useState(false)
//   const [loadingMessage, setLoadingMessage] = useState<string | null>(null)

//   useEffect(() => {
//     const getAccounts = async () => {
//       try {
//         const accountAddrs = await Promise.all(
//           (
//             await AccountStorage.get().getAccounts()
//           ).map(async (acc, index) => ({
//             id: index,
//             address: await compAddrToAztecAddrStr(acc.completeAddress),
//             name: acc.name,
//           })),
//         )
//         setAccounts(accountAddrs)
//         const index = await AccountStorage.get().getCurrentIndex()
//         if (index !== undefined) {
//           setSelectedIndex(index)
//         } else if (accountAddrs.length > 0) {
//           setSelectedIndex(0) // Default select first account if none selected
//         }
//       } catch (error) {
//         console.error("Failed to load accounts:", error)
//       }
//     }
//     getAccounts()
//   }, [])

//   const handleConfirm = async () => {
//     if (selectedIndex === undefined) return

//     try {
//       const account = accounts?.[selectedIndex]
//       sendMessage({
//         from: "popup",
//         type: POPUP_MESSAGE_TYPES.OBSIDION_LOAD_ACCOUNT_REQ,
//         payload: {
//           index: selectedIndex,
//         },
//       } as PopupMessage)
//       await new Promise((resolve) => setTimeout(resolve, 500))

//       await uiManager.confirm({ approved: true, address: account?.address })
//       setIsLoading(true)
//       setLoadingMessage("Connecting...")
//     } catch (error) {
//       console.error("Connection confirmation failed:", error)
//       setIsLoading(false)
//     }
//   }

//   const handleReject = async () => {
//     try {
//       await uiManager.reject()
//       setIsLoading(true)
//       setLoadingMessage("Cancelling...")
//       await new Promise((resolve) => setTimeout(resolve, 500))
//     } catch (error) {
//       console.error("Connection rejection failed:", error)
//     } finally {
//       setIsLoading(false)
//     }
//   }

//   return (
//     <div className="flex flex-col h-full">
//       <div className="flex-1 p-6">
//         <div className="flex items-center justify-between mb-4">
//           <h2 className="text-2xl font-semibold text-gray-800 dark:text-white">Connect</h2>
//         </div>

//         <div className="bg-blue-50 dark:bg-blue-900/30 rounded-lg p-4 mb-4 flex items-center gap-3">
//           <Shield className="w-5 h-5 text-blue-600 dark:text-blue-400 flex-shrink-0" />
//           <p className="text-sm text-blue-700 dark:text-blue-300">
//             An application is requesting to connect to your wallet
//           </p>
//         </div>

//         {accounts === null ? (
//           <div className="flex justify-center py-8">
//             <Loader2 className="w-8 h-8 animate-spin text-purple-500 dark:text-blue-500" />
//           </div>
//         ) : accounts.length > 0 ? (
//           <>
//             <h3 className="text-lg font-medium text-gray-700 dark:text-gray-300 mb-3">
//               Select account
//             </h3>
//             <div className="w-full space-y-2 mb-6 max-h-[240px] overflow-y-auto pr-1">
//               {accounts.map((account) => (
//                 <div
//                   key={account.id}
//                   onClick={() => setSelectedIndex(account.id)}
//                   className={`flex items-center rounded-xl p-4 transition-all cursor-pointer border-2 ${
//                     account.id === selectedIndex
//                       ? "border-purple-500 dark:border-blue-500 bg-purple-50 dark:bg-blue-900/30"
//                       : "border-transparent bg-gray-100 dark:bg-white/5 hover:bg-gray-200 dark:hover:bg-white/10"
//                   }`}
//                 >
//                   <div className="flex-1">
//                     <p className="font-medium text-gray-900 dark:text-white mb-1">{account.name}</p>
//                     <p className="text-sm text-gray-500 dark:text-gray-400">
//                       {shortenAddressSm(account.address)}
//                     </p>
//                   </div>
//                   {account.id === selectedIndex && (
//                     <CheckCircle2 className="w-5 h-5 text-purple-500 dark:text-blue-500 flex-shrink-0" />
//                   )}
//                 </div>
//               ))}
//             </div>
//           </>
//         ) : (
//           <div className="text-center py-6">
//             <p className="text-gray-500 dark:text-gray-400">
//               No accounts found. Please create an account first.
//             </p>
//           </div>
//         )}
//       </div>

//       <div className="border-t border-gray-200 dark:border-gray-700 p-6 fixed bottom-0 left-0 right-0 bg-white dark:bg-gray-900">
//         {!isLoading && !loadingMessage ? (
//           <div className="flex justify-between gap-4">
//             <button
//               onClick={handleReject}
//               className="flex-1 py-3 text-base font-medium bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-700 rounded-xl transition-colors"
//             >
//               Cancel
//             </button>
//             <button
//               onClick={handleConfirm}
//               disabled={selectedIndex === undefined}
//               className={`flex-1 py-3 text-base font-medium rounded-xl transition-all ${
//                 selectedIndex !== undefined
//                   ? "bg-purple-600 dark:bg-blue-600 text-white hover:bg-purple-700 dark:hover:bg-blue-700"
//                   : "bg-purple-300 dark:bg-blue-800/50 text-white/80 cursor-not-allowed"
//               }`}
//             >
//               Connect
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
