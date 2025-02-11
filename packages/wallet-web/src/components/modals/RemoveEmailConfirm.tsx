import { useState } from "react"
import { Loader2, AlertTriangle } from "lucide-react"
import { useAccountContext } from "src/contexts"
import { getEmailRegistry, emailToFixedByteArray, bytesToFields, removeEmailFromRegistry } from "src/utils/emailRegistry"
import { usePXEContext } from "src/contexts"
import { pedersenHash } from "src/utils/zklogin/utils.js"
import { Fr } from "@aztec/circuits.js"

interface RemoveEmailConfirmProps {
  opened: boolean
  onClose: () => void
  email: string
}

export function RemoveEmailConfirm({ opened, onClose, email }: RemoveEmailConfirmProps) {
  const { kernelAccount } = useAccountContext()
  const { pxe } = usePXEContext()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const handleRemoveEmail = async () => {
    if (!kernelAccount || !pxe) {
      setError("Wallet not initialized")
      return
    }

    setLoading(true)
    setError(null)

    try {
      const emailRegistry = await getEmailRegistry(pxe)
      if (!emailRegistry) {
        throw new Error("Email registry not initialized")
      }

      // Hash the email using the same process as in registration
      console.log("email: ", email)
      const emailBytes = emailToFixedByteArray(email)
      console.log("emailBytes: ", emailBytes)
      const emailFields = bytesToFields(emailBytes)
      console.log("emailFields: ", emailFields)
      const emailHashFr = await pedersenHash(emailFields)
      console.log("emailHashFr: ", emailHashFr)
      
      // Convert Fr to Field type expected by the contract
      const emailHash = Fr.fromString(emailHashFr.toString())

      // Call the remove_email function
      const tx = await emailRegistry
        .withWallet(kernelAccount)
        .methods.remove_email(emailHash)
        .send()

      await tx.wait()
      console.log("Email removed successfully from contract")

      // Remove from local storage
      const walletAddress = kernelAccount.getAddress().toString()
      removeEmailFromRegistry(walletAddress)
      console.log("Email removed successfully from local storage")

      onClose()
    } catch (err) {
      console.error("Failed to remove email:", err)
      setError("Failed to remove email. Please try again.")
    } finally {
      setLoading(false)
    }
  }

  if (!opened) return null

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
      <div className="w-full max-w-[400px] rounded-lg bg-white dark:bg-gray-900 p-6 text-gray-900 dark:text-white shadow-xl">
        <div className="mb-6 flex items-center justify-between">
          <h2 className="text-2xl font-bold text-gray-800 dark:text-gray-200">Remove Email</h2>
          <button
            onClick={onClose}
            className="text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 focus:outline-none focus:ring-2 focus:ring-gray-400 dark:focus:ring-gray-500 rounded-full p-1"
          >
            <svg className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M6 18L18 6M6 6l12 12"
              />
            </svg>
          </button>
        </div>

        <div className="flex flex-col items-center space-y-4 text-center">
          <AlertTriangle className="h-12 w-12 text-yellow-500" />
          <div>
            <h3 className="text-xl font-bold text-gray-800 dark:text-gray-200 mb-2">
              Are you sure?
            </h3>
            <p className="text-gray-600 dark:text-gray-400">
              This will remove your email ({email}) from the registry. This action cannot be undone.
            </p>
          </div>

          {error && (
            <div className="mt-4 rounded-md bg-red-100 dark:bg-red-900/50 p-4 text-red-700 dark:text-red-200">
              {error}
            </div>
          )}

          <div className="flex gap-4 mt-6">
            <button
              onClick={onClose}
              className="px-4 py-2 text-gray-600 dark:text-gray-400 bg-gray-100 dark:bg-gray-800 rounded-md hover:bg-gray-200 dark:hover:bg-gray-700 focus:outline-none focus:ring-2 focus:ring-gray-400 dark:focus:ring-gray-500 transition-colors"
            >
              Cancel
            </button>
            <button
              onClick={handleRemoveEmail}
              disabled={loading}
              className="px-4 py-2 text-white bg-red-500 rounded-md hover:bg-red-600 focus:outline-none focus:ring-2 focus:ring-red-500 focus:ring-offset-2 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {loading ? (
                <div className="flex items-center">
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Removing...
                </div>
              ) : (
                "Remove Email"
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
} 