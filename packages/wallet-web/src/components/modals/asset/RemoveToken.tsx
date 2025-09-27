import { X } from "lucide-react"
import { useState } from "react"
import { TokenService } from "@obsidion/sdk"
import { Token, shortenAddress, useAssetContext } from "@obsidion/front-core"

interface RemoveTokenModalProps {
  opened: boolean
  tokenService: TokenService | null
  onClose: () => void
  onSave: (token: Token) => Promise<void>
}

export function RemoveTokenModal({ opened, onClose, onSave }: RemoveTokenModalProps) {
  const { assets } = useAssetContext()
  const [selectedIndex, setSelectedIndex] = useState<number | undefined>(undefined)
  const [isSubmitting, setIsSubmitting] = useState(false)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault() // Add this line to prevent form submission
    setIsSubmitting(true)
    if (selectedIndex === undefined) {
      console.log("No token selected")
      setIsSubmitting(false)
      return
    }

    if (!assets) {
      console.log("No assets found")
      setIsSubmitting(false)
      return
    }

    await onSave(assets[selectedIndex])
    setIsSubmitting(false)
    onClose()
  }

  if (!opened) return null
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50"
      onClick={isSubmitting ? undefined : onClose}
    >
      <div
        className="w-full max-w-[600px] rounded-lg bg-white p-6 shadow-xl dark:bg-gray-800"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-6 flex items-center justify-between">
          <h2 className="text-xl font-bold text-gray-900 dark:text-white">Remove Token</h2>
          <button
            onClick={onClose}
            className="text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200"
          >
            <X className="h-6 w-6" />
            <span className="sr-only">Close</span>
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {!assets || assets.length === 0 ? (
            <p className="text-center text-gray-500 dark:text-gray-400">No tokens found.</p>
          ) : (
            <>
              <div className="space-y-2">
                {assets &&
                  assets.map((asset, index) => (
                    <label
                      key={asset.address}
                      className={`flex cursor-pointer items-center space-x-3 rounded-md border-2 border-transparent p-3 ${
                        index === selectedIndex
                          ? "border-purple-300 bg-purple-50 dark:border-blue-500 dark:bg-blue-900/50"
                          : "hover:bg-gray-50 dark:hover:bg-gray-700/50"
                      }`}
                    >
                      <input
                        type="radio"
                        checked={index === selectedIndex}
                        onChange={() => setSelectedIndex(index)}
                        className="h-5 w-5 text-purple-600 dark:text-blue-400"
                      />
                      <div className="flex flex-col flex-grow">
                        <p className="text-gray-900 dark:text-gray-100">
                          <span className="font-semibold">{asset.name}</span>
                        </p>
                        <p className="text-gray-500 dark:text-gray-100/50">
                          {shortenAddress(asset.address)}
                        </p>
                      </div>
                    </label>
                  ))}
              </div>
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
                  Remove Token
                </button>
              </div>
            </>
          )}
        </form>
      </div>
    </div>
  )
}
