import { X } from "lucide-react"
import { useEffect, useState } from "react"
import { AccountTokenService } from "src/backend"
import { Token } from "src/types"
import { shortenAddress } from "src/utils"

interface RemoveTokenModalProps {
  opened: boolean
  accountTokenService: AccountTokenService | null
  onClose: () => void
  onSave: (address: string) => Promise<void>
}

// export function RemoveTokenModal(
//   { opened, accountTokenService, onClose, onSave }: RemoveTokenModalProps = {
//     opened: false,
//     accountTokenService: null,
//     onClose: () => {},
//     onSave: () => Promise.resolve(),
//   },
// ) {

export function RemoveTokenModal({
  opened,
  accountTokenService,
  onClose,
  onSave,
}: RemoveTokenModalProps) {
  const [tokens, setTokens] = useState<Token[]>([])
  const [selectedIndex, setSelectedIndex] = useState<number | undefined>(undefined)
  console.log("selectedIndex in RemoveTokenModal: ", selectedIndex)
  console.log("tokens in RemoveTokenModal: ", tokens)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault() // Add this line to prevent form submission

    if (selectedIndex === undefined) {
      console.log("No token selected")
      return
    }

    await onSave(tokens[selectedIndex].address)
    onClose()
  }

  useEffect(() => {
    if (opened && accountTokenService) {
      const tokens = accountTokenService.getCurrentAccountTokens()
      console.log("tokens in RemoveTokenModal: ", tokens)
      setTokens(tokens)
      setSelectedIndex(0)
    }
  }, [opened, accountTokenService])

  if (!opened) return null
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
      <div className="w-full max-w-[600px] rounded-lg bg-white p-6 shadow-xl dark:bg-gray-800">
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
          {tokens.length === 0 ? (
            <p className="text-gray-500 dark:text-gray-400">No tokens found.</p>
          ) : (
            <div className="space-y-2">
              {tokens.map((token, index) => (
                <label
                  key={token.address}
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
                      <span className="font-semibold">{token.name}</span>
                    </p>
                    <p className="text-gray-500 dark:text-gray-100/50">
                      {shortenAddress(token.address)}
                    </p>
                  </div>
                </label>
              ))}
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
              Remove Token
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
