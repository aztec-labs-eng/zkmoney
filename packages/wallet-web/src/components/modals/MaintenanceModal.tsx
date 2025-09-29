import { AlertTriangle, Wrench, Twitter } from "lucide-react"
import { obsidionLogoDark2, obsidionLogoLight2 } from "@obsidion/front-core"

interface MaintenanceModalProps {
  isOpen: boolean
}

export function MaintenanceModal({ isOpen }: MaintenanceModalProps) {
  if (!isOpen) return null

  return (
    <div
      className="fixed inset-0 z-[9999] flex items-center justify-center bg-primary/5 backdrop-blur-sm"
      style={{
        position: "fixed",
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
      }}
    >
      <div
        className="w-full max-w-md rounded-xl bg-white p-8 shadow-2xl dark:bg-gray-800 animate-scaleIn mx-4"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Logo and Title */}
        <div className="flex flex-col items-center text-center mb-6">
          <div className="mb-4">
            <img src={obsidionLogoDark2} alt="Obsidion Logo" className="h-12 hidden dark:block" />
            <img src={obsidionLogoLight2} alt="Obsidion Logo" className="h-12 dark:hidden" />
          </div>
          <div className="flex items-center justify-center w-16 h-16 bg-orange-100 dark:bg-orange-900/30 rounded-full mb-4">
            <Wrench className="h-8 w-8 text-orange-600 dark:text-orange-400" />
          </div>
          <h2 className="text-2xl font-bold text-gray-900 dark:text-white mb-2">
            Under Maintenance
          </h2>
        </div>

        {/* Message */}
        <div className="text-center space-y-4">
          <div className="flex items-start justify-center text-amber-600 dark:text-amber-400 mb-4">
            <AlertTriangle className="h-5 w-5 mr-2 mt-0.5 flex-shrink-0" />
            <div className="text-left">
              <p className="text-gray-700 dark:text-gray-300 leading-relaxed">
                Obsidion Wallet is currently under maintenance to support the latest Aztec testnet
                upgrade.
              </p>
            </div>
          </div>

          <p className="text-gray-600 dark:text-gray-400 text-sm">
            We're working hard to bring you the best experience with enhanced features and improved
            stability.
          </p>

          <p className="text-gray-800 dark:text-gray-200 font-medium">
            The app will be back online soon. Thank you for your patience!
          </p>
        </div>

        {/* Footer */}
        <div className="mt-8 pt-6 border-t border-gray-200 dark:border-gray-700">
          <div className="flex flex-col items-center space-y-3">
            <p className="text-center text-xs text-gray-500 dark:text-gray-400">
              For updates, follow us on our official channels
            </p>
            <a
              href="https://x.com/ObsidionWallet"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-2 px-4 py-2 bg-blue-500 hover:bg-blue-600 text-white rounded-lg transition-colors text-sm font-medium"
            >
              <Twitter className="h-4 w-4" />
              Follow @ObsidionWallet
            </a>
          </div>
        </div>
      </div>
    </div>
  )
}
