import { MouseEvent } from "react"
import { Info, X } from "lucide-react"

interface ZKPassportInfoProps {
  isOpen: boolean
  onClose: () => void
}

export function ZKPassportInfo({ isOpen, onClose }: ZKPassportInfoProps) {
  if (!isOpen) return null

  // Handle clicks on the backdrop to close the modal
  const handleBackdropClick = (e: MouseEvent<HTMLDivElement>) => {
    // Only close if the click is directly on the backdrop, not on the modal content
    if (e.target === e.currentTarget) {
      onClose()
    }
  }

  return (
    <div
      className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4"
      onClick={handleBackdropClick}
    >
      <div className="bg-white dark:bg-gray-800 rounded-lg shadow-lg max-w-md w-full max-h-[90vh] overflow-y-auto">
        <div className="p-4 border-b border-gray-200 dark:border-gray-700 flex justify-between items-center">
          <h3 className="text-lg font-semibold text-gray-800 dark:text-gray-200">
            About ZKPassport
          </h3>
          <button
            onClick={onClose}
            className="text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-4">
          <div className="space-y-4 text-gray-700 dark:text-gray-300">
            <p>
              ZKPassport is a privacy-preserving identity verification system that allows you to
              prove your identity without revealing personal information.
            </p>

            <h4 className="font-medium text-gray-800 dark:text-gray-200">How it works:</h4>
            <ol className="list-decimal pl-5 space-y-2">
              <li>Follow the link below to get the ZKPassport app</li>
              <li>
                Download the Start receiving directly to your email by associating it with your
                account. app on your mobile device
              </li>
              <li>Scan your passport or ID document</li>
              <li>Generate zero-knowledge proofs of your identity</li>
              <li>Use these proofs to verify your identity without revealing any personal data</li>
            </ol>

            <h4 className="font-medium text-gray-800 dark:text-gray-200">Benefits:</h4>
            <ul className="list-disc pl-5 space-y-2">
              <li>Privacy-preserving: Only proves what's necessary without revealing other data</li>
              <li>Secure: Uses cryptographic zero-knowledge proofs</li>
              <li>
                User-controlled: You decide when and where to share your verification, we only
                verify that you have a valid passport, no additional information is shared
              </li>
              <li>
                Interacting with accounts that are verified by ZKPassport allows you to know that
                you are interacting with a real person
              </li>
            </ul>

            <div className="mt-6 flex justify-center">
              <a
                href="https://zkpassport.id"
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-2 px-4 py-2 bg-purple-600 dark:bg-blue-600 text-white rounded-md hover:bg-purple-700 dark:hover:bg-blue-700 transition-colors focus:outline-none focus:ring-2 focus:ring-purple-500 dark:focus:ring-blue-600 focus:ring-offset-2 focus:ring-offset-white dark:focus:ring-offset-gray-900"
              >
                Get the ZKPassport App
              </a>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

export function ZKPassportInfoButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className="flex items-center gap-2 px-4 py-2 bg-purple-600 dark:bg-blue-600 text-white rounded-md hover:bg-purple-700 dark:hover:bg-blue-700 transition-colors focus:outline-none focus:ring-2 focus:ring-purple-500 dark:focus:ring-blue-600 focus:ring-offset-2 focus:ring-offset-white dark:focus:ring-offset-gray-900"
      title="About zkPassport"
    >
      <p>Info</p>
      <Info className="w-5 h-5" />
    </button>
  )
}
