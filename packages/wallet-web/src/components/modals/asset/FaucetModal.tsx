import { X, Check, ChevronDown, Shield, Info } from "lucide-react"
import { useEffect, useState } from "react"
import { faucetAssets, getLogoForSymbol } from "@obsidion/front-core"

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
  const [selectedToken, setSelectedToken] = useState(AVAILABLE_TOKENS[0]?.symbol || "")
  const [selectedAmount] = useState(0)
  const [showTokenDropdown, setShowTokenDropdown] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState<boolean>(false)

  useEffect(() => {
    if (success === true) {
      setTimeout(() => {
        setSuccess(false)
        setSelectedToken(AVAILABLE_TOKENS[0]?.symbol || "")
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
    } catch (error) {
      setError(error instanceof Error ? error.message : "An unknown error occurred")
    } finally {
      setLoading(false)
    }
  }

  const selectedTokenData = AVAILABLE_TOKENS.find((token) => token.symbol === selectedToken)
  const mockReceiveAmount = selectedTokenData ? selectedTokenData.amount : "0"
  const mockFees = 0 // Always $0 for sponsored
  const total = selectedAmount + mockFees

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[420px] rounded-2xl bg-white p-6 shadow-xl dark:bg-gray-800"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="mb-6 flex items-center justify-between">
          <div>
            <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
              Claim Testnet Assets
            </h2>
          </div>
          <button
            onClick={onClose}
            className="text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-6">
          {/* Receive Section */}
          <div className="space-y-3">
            <label className="text-sm font-medium text-gray-700 dark:text-gray-300">Receive</label>
            <div className="relative">
              <button
                type="button"
                onClick={() => setShowTokenDropdown(!showTokenDropdown)}
                className="w-full flex items-center justify-between p-4 rounded-lg border border-gray-200 hover:border-gray-300 dark:border-gray-600 dark:hover:border-gray-500 transition-colors"
              >
                <div className="flex items-center gap-3">
                  {selectedTokenData?.logo && (
                    <img
                      src={selectedTokenData.logo}
                      alt={`${selectedTokenData.symbol} logo`}
                      className="w-8 h-8 rounded-full"
                    />
                  )}
                  <div className="text-left">
                    <div className="text-2xl font-bold text-gray-900 dark:text-white">
                      {mockReceiveAmount} {selectedTokenData?.symbol}
                    </div>
                  </div>
                </div>
                <ChevronDown className="h-5 w-5 text-gray-400" />
              </button>

              {/* Token Dropdown */}
              {showTokenDropdown && (
                <div className="absolute top-full left-0 right-0 mt-1 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-600 rounded-lg shadow-lg z-10 max-h-48 overflow-y-auto">
                  {AVAILABLE_TOKENS.map((token) => (
                    <button
                      key={token.symbol}
                      type="button"
                      onClick={() => {
                        setSelectedToken(token.symbol)
                        setShowTokenDropdown(false)
                      }}
                      className="w-full flex items-center gap-3 p-3 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors"
                    >
                      {token.logo && (
                        <img
                          src={token.logo}
                          alt={`${token.symbol} logo`}
                          className="w-6 h-6 rounded-full"
                        />
                      )}
                      <div className="text-left">
                        <div className="font-medium text-gray-900 dark:text-white">
                          {token.name}
                        </div>
                        <div className="text-sm text-gray-500 dark:text-gray-400">
                          {token.symbol}
                        </div>
                      </div>
                      {selectedToken === token.symbol && (
                        <Check className="h-4 w-4 text-purple-600 dark:text-blue-400 ml-auto" />
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Fee Breakdown */}
          <div className="space-y-3 py-4 border-t border-gray-200 dark:border-gray-600">
            <div className="flex justify-between text-md">
              <span className="text-gray-900 dark:text-gray-200">Fees</span>
              <div className="flex items-center gap-2">
                <Shield className="h-4 w-4 text-green-500" />
                <span className="text-green-600 dark:text-green-400 font-medium">Sponsored</span>
              </div>
            </div>
            <div className="flex justify-between text-base text-sm">
              <span className="text-gray-600 dark:text-white">Total Cost:</span>
              <span className="text-gray-600 dark:text-white">${total.toFixed(2)}</span>
            </div>
          </div>

          {/* Info Notice */}
          <div className="flex items-start gap-2 p-3 bg-blue-50 dark:bg-blue-900/30 rounded-lg">
            <Info className="w-4 h-4 text-blue-600 dark:text-blue-400 mt-0.5 flex-shrink-0" />
            <p className="text-sm text-blue-700 dark:text-blue-300">
              This is a testnet transaction. All transaction fees are sponsored and you'll receive
              testnet assets.
            </p>
          </div>

          {/* Action Button */}
          <div className="pt-2">
            {loading ? (
              <div className="w-full h-12 rounded-lg bg-purple-100 dark:bg-blue-900/30 flex items-center justify-center">
                <div className="w-5 h-5 border-t-2 border-b-2 border-purple-500 dark:border-blue-500 rounded-full animate-spin" />
              </div>
            ) : success === true ? (
              <div className="w-full h-12 rounded-lg bg-green-100 dark:bg-green-900/30 flex items-center justify-center">
                <p className="text-green-700 dark:text-green-300 font-medium">Claim Successful!</p>
              </div>
            ) : (
              <button
                type="submit"
                disabled={!selectedToken}
                className="w-full h-12 rounded-lg bg-purple-600 hover:bg-purple-700 disabled:bg-purple-300 disabled:cursor-not-allowed text-white font-medium transition-colors dark:bg-blue-600 dark:hover:bg-blue-700 dark:disabled:bg-blue-800/50"
              >
                Claim Asset
              </button>
            )}
          </div>

          {error && <p className="text-red-500 text-center text-sm">{error}</p>}
        </form>
      </div>
    </div>
  )
}
