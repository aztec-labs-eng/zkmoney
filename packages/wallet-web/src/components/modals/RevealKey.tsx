import { Copy } from "lucide-react"
import { useState } from "react"
import { useAccountContext } from "src/contexts"
import { useCopyText } from "src/hooks"

interface RevealKeyModalProps {
  opened: boolean
  onClose: () => void
}
export function RevealKey(
  { opened, onClose }: RevealKeyModalProps = {
    opened: false,
    onClose: () => {},
  },
) {
  if (!opened) return null
  const { obsidionAccount } = useAccountContext()

  const [showSecretKey, setShowSecretKey] = useState(false)
  const [secretKey, setSecretKey] = useState<string | null>(null)
  const { copied, copyText } = useCopyText()

  const confirmRevealKey = () => {
    if (!obsidionAccount) return
    const key = obsidionAccount.getSecretKey().toString()
    if (key) {
      setSecretKey(key)
      setShowSecretKey(true)
    }
  }

  const closeModal = () => {
    onClose()
    setShowSecretKey(false)
    setSecretKey(null)
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      {/* Overlay - updated with correct opacity */}
      <div className="fixed inset-0 bg-black bg-opacity-50" onClick={closeModal} />

      {/* Modal Content - kept as is, just ensuring it's above the overlay */}
      <div className="z-10 bg-white dark:bg-gray-800 p-6 rounded-md w-11/12 max-w-md">
        {!showSecretKey ? (
          <>
            <h2 className="text-xl font-semibold text-gray-800 dark:text-gray-200 mb-4">
              Reveal Secret Key
            </h2>
            <p className="text-sm text-gray-600 dark:text-gray-400 mb-6">
              Are you sure you want to reveal your secret key? Make sure no one is watching your
              screen.
            </p>
            <div className="flex justify-end space-x-4">
              <button
                onClick={closeModal}
                className="px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-300 bg-gray-200 dark:bg-gray-700 rounded-md hover:bg-gray-300 dark:hover:bg-gray-600 transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={confirmRevealKey}
                className="px-4 py-2 text-sm font-medium text-purple-600 dark:text-white bg-purple-50 dark:bg-blue-900 rounded-md hover:bg-purple-100 dark:hover:bg-blue-800 transition-colors whitespace-nowrap inline-flex items-center"
              >
                Confirm
              </button>
            </div>
          </>
        ) : (
          <>
            <h2 className="text-xl font-semibold text-gray-800 dark:text-gray-200 mb-4">
              Your Secret Key
            </h2>
            <div className="bg-gray-100 dark:bg-gray-700 p-4 rounded-md mb-6">
              <p className="text-sm text-gray-800 dark:text-gray-200 break-all">{secretKey}</p>
            </div>
            <div className="flex justify-between">
              <button
                onClick={closeModal}
                className="px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-300 bg-gray-200 dark:bg-gray-700 rounded-md hover:bg-gray-300 dark:hover:bg-gray-600 transition-colors inline-flex items-center"
              >
                Close
              </button>

              <button
                onClick={() => secretKey && copyText(secretKey)}
                className="px-4 py-2 text-sm font-medium text-purple-600 dark:text-white bg-purple-50 dark:bg-blue-900 rounded-md hover:bg-purple-100 dark:hover:bg-blue-800 transition-colors whitespace-nowrap inline-flex items-center"
              >
                <Copy className="w-4 h-4 mr-2" />
                {copied ? "Copied!" : "Copy"}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
