import { X, Search } from "lucide-react"
import { useState } from "react"
import { useAccountContext } from "src/contexts/useAccountContext"
import { useNetworkContext } from "src/contexts"
import { AztecAddress } from "@aztec/aztec.js"
import { useEmail } from "src/hooks"

interface CreateEntryModalProps {
  opened: boolean
  onClose: () => void
  onSave: (name: string, address: string, email?: string) => void
}

export function CreateEntry(
  { opened, onClose, onSave }: CreateEntryModalProps = {
    opened: false,
    onClose: () => {},
    onSave: () => {},
  },
) {
  const { pxe } = useNetworkContext()
  const [name, setName] = useState("")
  const [address, setAddress] = useState("")
  const [email, setEmail] = useState("")
  const [isSearching, setIsSearching] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const { kernelAccount } = useAccountContext()
  const { emailRegistryService } = useEmail()
  if (!opened) return null

  const handleFindAddress = async () => {
    if (!emailRegistryService || !email || !pxe || !kernelAccount) return

    setIsSearching(true)
    setError(null) // Clear any previous errors

    try {
      const associatedAddress = await emailRegistryService.getRegisteredAddress(email)
      if (associatedAddress) {
        const aztecAddress = AztecAddress.fromString(associatedAddress)
        await pxe.registerSender(aztecAddress)
        setAddress(associatedAddress)
      } else {
        throw new Error("No account found with this email address")
      }
    } catch (error) {
      console.error("Failed to find address:", error)
      setError(error instanceof Error ? error.message : "Failed to find address")
    } finally {
      setIsSearching(false)
    }
  }

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    onSave(name, address, email || undefined)
    setName("")
    setAddress("")
    setEmail("")
    onClose()
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
      <div className="w-full max-w-[600px] rounded-lg bg-white p-6 shadow-xl dark:bg-gray-800">
        <div className="mb-6 flex items-center justify-between">
          <h2 className="text-xl font-bold text-gray-900 dark:text-white">Add contact</h2>
          <button
            onClick={onClose}
            className="text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200"
          >
            <X className="h-6 w-6" />
            <span className="sr-only">Close</span>
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-2">
            <label
              htmlFor="name"
              className="block text-sm font-medium text-gray-700 dark:text-gray-300"
            >
              Name <span className="text-purple-600 dark:text-blue-400">*</span>
            </label>
            <input
              id="name"
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full rounded-md border-2 border-gray-300 p-2 shadow-sm focus:border-purple-300 focus:ring focus:ring-purple-200 focus:ring-opacity-50 dark:border-gray-600 dark:bg-gray-700 dark:text-white dark:focus:border-blue-300 dark:focus:ring-blue-200"
            />
          </div>

          <div className="space-y-2">
            <label
              htmlFor="email"
              className="block text-sm font-medium text-gray-700 dark:text-gray-300"
            >
              Email
            </label>
            <div className="flex gap-2">
              <input
                id="email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="flex-1 rounded-md border-2 border-gray-300 p-2 shadow-sm focus:border-purple-300 focus:ring focus:ring-purple-200 focus:ring-opacity-50 dark:border-gray-600 dark:bg-gray-700 dark:text-white dark:focus:border-blue-300 dark:focus:ring-blue-200"
              />
              <button
                type="button"
                onClick={handleFindAddress}
                disabled={!email || isSearching}
                className="flex items-center gap-2 rounded-md bg-purple-50 px-4 py-2 text-sm font-medium text-purple-600 hover:bg-purple-100 disabled:opacity-50 disabled:cursor-not-allowed dark:bg-blue-900 dark:text-white dark:hover:bg-blue-800"
              >
                <Search className="h-4 w-4" />
                {isSearching ? "Finding..." : "Find"}
              </button>
            </div>
          </div>

          <div className="space-y-2">
            <label
              htmlFor="address"
              className="block text-sm font-medium text-gray-700 dark:text-gray-300"
            >
              Address <span className="text-purple-600 dark:text-blue-400">*</span>
            </label>
            <input
              id="address"
              type="text"
              required
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              className="w-full rounded-md border-2 border-gray-300 p-2 shadow-sm focus:border-purple-300 focus:ring focus:ring-purple-200 focus:ring-opacity-50 dark:border-gray-600 dark:bg-gray-700 dark:text-white dark:focus:border-blue-300 dark:focus:ring-blue-200"
            />
          </div>

          {error && (
            <div className="my-4 p-2 text-center rounded-sm bg-red-100 dark:bg-red-900/50 text-red-700 dark:text-red-200">
              {error}
            </div>
          )}

          <div className="mt-6 flex justify-end space-x-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg px-4 py-2 text-sm font-medium text-purple-600 hover:bg-purple-50 dark:text-blue-400 dark:hover:bg-blue-900"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-lg bg-purple-50 px-4 py-2 text-sm font-medium text-purple-600 hover:bg-purple-100 dark:bg-blue-900 dark:text-white dark:hover:bg-blue-800"
            >
              Save
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
