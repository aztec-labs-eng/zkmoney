import { X, Check } from "lucide-react"
import { useEffect, useState } from "react"
import { faucetAssets, getLogoForSymbol } from "src/backend"

interface FaucetModalProps {
  opened: boolean
  onClose: () => void
  onFaucet: (tokenType: string) => Promise<void>
}

const AVAILABLE_TOKENS = faucetAssets.map((asset) => ({
  ...asset,
  logo: getLogoForSymbol(asset.symbol) || "",
}))

export function FaucetModal(
  { opened, onClose, onFaucet }: FaucetModalProps = {
    opened: false,
    onClose: () => {},
    onFaucet: async () => {},
  },
) {
  const [selectedToken, setSelectedToken] = useState("")
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState<boolean>(false)

  useEffect(() => {
    if (success === true) {
      setTimeout(() => {
        setSuccess(false)
        setSelectedToken("")
        onClose()
      }, 2000)
    }
  }, [success])

  if (!opened) return null

  const handleSubmit = async (e: React.FormEvent) => {
    setSuccess(false)
    setError(null)
    setLoading(true)
    e.preventDefault()
    try {
      await onFaucet(selectedToken)
      setSuccess(true)
    } catch (error: any) {
      setError(error.message)
    } finally {
      setLoading(false)
    }
  }

  const handleTokenSelect = (tokenSymbol: string) => {
    setSelectedToken(tokenSymbol)
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
      <div className="w-full max-w-[600px] rounded-lg bg-white p-6 shadow-xl dark:bg-gray-800">
        <div className="mb-6 flex items-center justify-between">
          <h2 className="text-xl font-bold text-gray-900 dark:text-white">Claim Faucet Assets</h2>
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
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300">
              Select Asset <span className="text-purple-600 dark:text-blue-400">*</span>
            </label>
            <div className="space-y-2 max-h-64 overflow-y-auto">
              {AVAILABLE_TOKENS.map((token) => (
                <div
                  key={token.symbol}
                  onClick={() => handleTokenSelect(token.symbol)}
                  className={`flex items-center justify-between p-3 rounded-lg border-2 cursor-pointer transition-all duration-200 ${
                    selectedToken === token.symbol
                      ? "border-purple-300 bg-purple-50 dark:border-blue-300 dark:bg-blue-900/30"
                      : "border-gray-200 hover:border-gray-300 dark:border-gray-600 dark:hover:border-gray-500"
                  }`}
                >
                  <div className="flex items-center gap-3">
                    {token.logo && (
                      <img
                        src={token.logo}
                        alt={`${token.symbol} logo`}
                        className="w-8 h-8 rounded-full"
                      />
                    )}
                    <div>
                      <p className="font-medium text-gray-800 dark:text-gray-200">{token.name}</p>
                      <p className="text-sm text-gray-600 dark:text-gray-300 font-medium">
                        Amount: {token.amount} {token.symbol}
                      </p>
                    </div>
                  </div>
                  <div
                    className={`w-5 h-5 rounded-full border-2 flex items-center justify-center ${
                      selectedToken === token.symbol
                        ? "border-purple-500 bg-purple-500 dark:border-blue-500 dark:bg-blue-500"
                        : "border-gray-300 dark:border-gray-600"
                    }`}
                  >
                    {selectedToken === token.symbol && <Check className="w-3 h-3 text-white" />}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className={`mt-6 flex justify-end items-center space-x-4 ${loading ? "mr-6" : ""}`}>
            {success !== true && (
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg px-4 py-2 text-sm font-medium text-purple-600 hover:bg-purple-50 dark:text-blue-400 dark:hover:bg-blue-900"
              >
                Cancel
              </button>
            )}
            {loading ? (
              <div className="w-4 h-4 p-2 border-t-2 border-b-2 border-purple-500 dark:border-blue-500 rounded-full animate-spin" />
            ) : success === true ? (
              <p className="text-green-400">Asset Successfully Claimed!</p>
            ) : (
              <button
                type="submit"
                disabled={!selectedToken}
                className="rounded-lg bg-purple-50 px-4 py-2 text-sm font-medium text-purple-600 hover:bg-purple-100 dark:bg-blue-900 dark:text-white dark:hover:bg-blue-800 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Claim Asset
              </button>
            )}
          </div>
          {error && <p className="text-red-500 text-right">{error}</p>}
        </form>
      </div>
    </div>
  )
}
