import { MouseEvent, useRef, useEffect } from "react"
import { Info, X, Shield, UserCheck, Lock, Globe } from "lucide-react"

interface ZKPassportInfoProps {
  isOpen: boolean
  onClose: () => void
}

export function ZKPassportInfo({ isOpen, onClose }: ZKPassportInfoProps) {
  const modalRef = useRef<HTMLDivElement>(null)

  // Handle ESC key to close modal
  useEffect(() => {
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape" && isOpen) onClose()
    }
    window.addEventListener("keydown", handleEsc)
    return () => window.removeEventListener("keydown", handleEsc)
  }, [isOpen, onClose])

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
      className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-4 backdrop-blur-sm transition-opacity duration-300 ease-in-out"
      onClick={handleBackdropClick}
    >
      <div
        ref={modalRef}
        className="bg-white dark:bg-gray-800 rounded-xl shadow-2xl max-w-md w-full max-h-[90vh] overflow-y-auto animate-in fade-in slide-in-from-bottom-4 duration-300"
      >
        <div className="p-5 border-b border-gray-200 dark:border-gray-700 flex justify-between items-center">
          <h3 className="text-xl font-bold text-gray-800 dark:text-gray-100 flex items-center gap-2">
            <Shield className="w-5 h-5 text-purple-600 dark:text-blue-400" />
            About ZKPassport
          </h3>
          <button
            onClick={onClose}
            className="text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 rounded-full p-1 hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
            aria-label="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6">
          <div className="space-y-6 text-gray-700 dark:text-gray-300">
            <div className="bg-purple-50 dark:bg-gray-700/50 rounded-lg p-4 border-l-4 border-purple-500 dark:border-blue-500">
              <p className="text-gray-800 dark:text-gray-200">
                ZKPassport is a privacy-preserving identity verification system that allows you to
                prove your identity without revealing personal information.
              </p>
            </div>

            <div>
              <h4 className="font-semibold text-lg text-gray-800 dark:text-gray-100 mb-3 flex items-center gap-2">
                <UserCheck className="w-5 h-5 text-purple-600 dark:text-blue-400" />
                How it works:
              </h4>
              <ol className="list-decimal pl-6 space-y-3">
                <li>Follow the link below to get the ZKPassport app</li>
                <li>Download the app on your mobile device</li>
                <li>Scan your passport or ID document</li>
                <li>Generate zero-knowledge proofs of your identity</li>
                <li>
                  Use these proofs to verify your identity without revealing any personal data
                </li>
              </ol>
            </div>

            <div>
              <h4 className="font-semibold text-lg text-gray-800 dark:text-gray-100 mb-3 flex items-center gap-2">
                <Lock className="w-5 h-5 text-purple-600 dark:text-blue-400" />
                Benefits:
              </h4>
              <ul className="space-y-3">
                {[
                  "Privacy-preserving: Only proves what's necessary without revealing other data",
                  "Secure: Uses cryptographic zero-knowledge proofs",
                  "User-controlled: You decide when and where to share your verification",
                  "Verification ensures you're interacting with real people",
                ].map((benefit, i) => (
                  <li key={i} className="flex items-start gap-2">
                    <div className="mt-1 min-w-5 h-5 rounded-full bg-purple-100 dark:bg-blue-900/30 flex items-center justify-center">
                      <div className="w-2 h-2 rounded-full bg-purple-600 dark:bg-blue-500" />
                    </div>
                    <span>{benefit}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="mt-8 flex justify-center">
              <a
                href="https://zkpassport.id"
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-2 px-5 py-3 bg-gradient-to-r from-purple-600 to-purple-700 dark:from-blue-600 dark:to-blue-700 text-white rounded-lg hover:shadow-lg transition-all duration-300 focus:outline-none focus:ring-2 focus:ring-purple-500 dark:focus:ring-blue-600 focus:ring-offset-2 focus:ring-offset-white dark:focus:ring-offset-gray-900 font-medium"
              >
                <Globe className="w-5 h-5" />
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
      className="flex items-center gap-2 px-4 py-2 bg-gradient-to-r from-purple-600 to-purple-700 dark:from-blue-600 dark:to-blue-700 text-white rounded-md hover:shadow-md transition-all duration-300 focus:outline-none focus:ring-2 focus:ring-purple-500 dark:focus:ring-blue-600 focus:ring-offset-2 focus:ring-offset-white dark:focus:ring-offset-gray-900"
      title="About zkPassport"
    >
      <p>Info</p>
      <Info className="w-5 h-5" />
    </button>
  )
}
