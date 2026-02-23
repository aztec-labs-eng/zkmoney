// import { AlertTriangle } from "lucide-react"

// type WarningModalProps = {
//   isOpen: boolean
//   onConfirm: (openObsidionApp: boolean) => Promise<void>
// }

// export function WarningModal({ isOpen, onConfirm }: WarningModalProps) {
//   if (!isOpen) return null

//   return (
//     <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm">
//       <div className="bg-white dark:bg-gray-800 rounded-xl shadow-2xl max-w-md w-full mx-4 p-6">
//         <div className="flex items-center gap-3 mb-4">
//           <div className="flex-shrink-0 w-10 h-10 rounded-full bg-orange-100 dark:bg-orange-900/30 flex items-center justify-center">
//             <AlertTriangle className="w-5 h-5 text-orange-600 dark:text-orange-400" />
//           </div>
//           <h2 className="text-lg font-semibold text-gray-900 dark:text-white">Important Notice</h2>
//         </div>

//         <div className="mb-6">
//           <p className="text-gray-700 dark:text-gray-300 leading-relaxed">
//             Keep <span className="font-medium">Obsidion Wallet tab</span> open while using the app.
//             If it's closed, view operations (e.g. token balance reading) won't work!!
//           </p>
//         </div>

//         <div className="flex justify-end gap-3">
//           <button
//             onClick={() => onConfirm(false)}
//             className="px-6 py-2.5 bg-gray-500 dark:bg-gray-600 text-white rounded-lg hover:bg-gray-600 dark:hover:bg-gray-700 transition-colors font-medium"
//           >
//             Already Open
//           </button>
//           <button
//             onClick={() => onConfirm(true)}
//             className="px-6 py-2.5 bg-green-600 dark:bg-green-600 text-white rounded-lg hover:bg-green-700 dark:hover:bg-green-700 transition-colors font-medium"
//           >
//             Open
//           </button>
//         </div>
//       </div>
//     </div>
//   )
// }
