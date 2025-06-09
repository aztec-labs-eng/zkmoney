import { X, ChevronDown, Check } from "lucide-react"
import { useEffect, useState } from "react"
import { faucetAssets, getLogoForSymbol, ContractService, Token } from "src/backend"
import { shortenAddress } from "src/utils"

interface AddTokenModalProps {
  opened: boolean
  onClose: () => void
  onSave: (address: string) => Promise<void>
}

export function AddTokenModal(
  { opened, onClose, onSave }: AddTokenModalProps = {
    opened: false,
    onClose: () => {},
    onSave: async () => {},
  },
) {
  const [address, setAddress] = useState("")
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState<boolean>(false)
  const [popularTokens, setPopularTokens] = useState<Token[]>([])
  const [popularTokensLoading, setPopularTokensLoading] = useState(false)
  const [selectedTokens, setSelectedTokens] = useState<Set<string>>(new Set())
  const [isDropdownOpen, setIsDropdownOpen] = useState(false)

  // Load popular tokens with their addresses
  useEffect(() => {
    const loadPopularTokens = async () => {
      if (!opened) return

      setPopularTokensLoading(true)
      try {
        const contractService = ContractService.getInstance()
        const tokensWithAddresses = (
          await Promise.all(
            faucetAssets.map(async (asset) => {
              try {
                const contractAddress = await contractService.getContractAddress(
                  asset.symbol as any,
                )
                return contractAddress
                  ? {
                      address: contractAddress.toString(),
                      name: asset.name,
                      symbol: asset.symbol,
                      decimals: asset.decimals,
                      logo: getLogoForSymbol(asset.symbol) || "",
                    }
                  : null
              } catch (error) {
                console.error(`Failed to get address for ${asset.symbol}:`, error)
                return null
              }
            }),
          )
        ).filter((token) => token !== null) as (Token & { logo: string })[]
        setPopularTokens(tokensWithAddresses)
      } catch (error) {
        console.error("Failed to load popular tokens:", error)
      } finally {
        setPopularTokensLoading(false)
      }
    }

    loadPopularTokens()
  }, [opened])

  useEffect(() => {
    if (success === true) {
      setTimeout(() => {
        setSuccess(false)
        setAddress("")
        setSelectedTokens(new Set())
        onClose()
      }, 2000)
    }
  }, [success])

  if (!opened) return null

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setSuccess(false)
    setError(null)
    setLoading(true)

    try {
      const tokensToAdd: string[] = []

      // Add selected popular tokens
      if (selectedTokens.size > 0) {
        tokensToAdd.push(...Array.from(selectedTokens))
      }

      // Add manual address if provided
      if (address.trim()) {
        tokensToAdd.push(address.trim())
      }

      if (tokensToAdd.length === 0) {
        setError("Please select popular tokens or enter an address")
        return
      }

      // Add tokens one by one
      for (const tokenAddress of tokensToAdd) {
        await onSave(tokenAddress)
      }

      setSuccess(true)
    } catch (error: any) {
      setError(error.message)
    } finally {
      setLoading(false)
    }
  }

  const handleTokenToggle = (tokenAddress: string) => {
    const newSelected = new Set(selectedTokens)
    if (newSelected.has(tokenAddress)) {
      newSelected.delete(tokenAddress)
    } else {
      newSelected.add(tokenAddress)
    }
    setSelectedTokens(newSelected)
  }

  const getSelectedTokensDisplay = () => {
    if (selectedTokens.size === 0) return "Select popular tokens"
    if (selectedTokens.size === 1) {
      const token = popularTokens.find((t) => selectedTokens.has(t.address!))
      return token ? `${token.name} (${token.symbol})` : "1 token selected"
    }
    // Show token names separated by commas for multiple selections
    const selectedTokenNames = popularTokens
      .filter((token) => token.address && selectedTokens.has(token.address))
      .map((token) => token.symbol)
      .join(", ")
    return selectedTokenNames || `${selectedTokens.size} tokens selected`
  }

  const getSubmitButtonText = () => {
    const hasSelectedTokens = selectedTokens.size > 0
    const hasManualAddress = address.trim().length > 0

    if (hasSelectedTokens && hasManualAddress) {
      return `Add ${selectedTokens.size + 1} Tokens`
    } else if (hasSelectedTokens) {
      return `Add ${selectedTokens.size} Token${selectedTokens.size > 1 ? "s" : ""}`
    } else if (hasManualAddress) {
      return "Add Token"
    } else {
      return "Add Token"
    }
  }

  const isSubmitDisabled = selectedTokens.size === 0 && !address.trim()

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
      <div className="w-full max-w-[600px] rounded-lg bg-white p-6 shadow-xl dark:bg-gray-800 max-h-[80vh] overflow-y-auto">
        <div className="mb-6 flex items-center justify-between">
          <h2 className="text-xl font-bold text-gray-900 dark:text-white">Add Token</h2>
          <button
            onClick={onClose}
            className="text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200"
          >
            <X className="h-6 w-6" />
            <span className="sr-only">Close</span>
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-6">
          {/* Popular Tokens Dropdown */}
          <div className="space-y-3">
            <h3 className="text-lg font-semibold text-gray-800 dark:text-gray-200">
              Popular Tokens
            </h3>

            {popularTokensLoading ? (
              <div className="flex justify-center items-center p-4">
                <div className="w-6 h-6 border-t-2 border-b-2 border-purple-500 dark:border-blue-500 rounded-full animate-spin" />
              </div>
            ) : (
              <div className="relative">
                {/* Dropdown Button */}
                <button
                  type="button"
                  onClick={() => setIsDropdownOpen(!isDropdownOpen)}
                  className="w-full flex items-center justify-between p-3 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 hover:border-purple-300 dark:hover:border-blue-300 transition-colors"
                >
                  <span className="text-gray-700 dark:text-gray-300">
                    {getSelectedTokensDisplay()}
                  </span>
                  <ChevronDown
                    className={`w-5 h-5 text-gray-500 transition-transform ${
                      isDropdownOpen ? "rotate-180" : ""
                    }`}
                  />
                </button>

                {/* Dropdown Content */}
                {isDropdownOpen && (
                  <div className="absolute top-full left-0 right-0 mt-1 bg-white dark:bg-gray-700 border border-gray-300 dark:border-gray-600 rounded-lg shadow-lg z-10 max-h-64 overflow-y-auto">
                    {popularTokens.map((token) => (
                      <div
                        key={token.symbol}
                        onClick={() => token.address && handleTokenToggle(token.address)}
                        className="flex items-center justify-between p-3 hover:bg-gray-50 dark:hover:bg-gray-600 cursor-pointer transition-colors"
                      >
                        <div className="flex items-center gap-3">
                          <div
                            className={`w-5 h-5 rounded border-2 flex items-center justify-center ${
                              token.address && selectedTokens.has(token.address)
                                ? "border-purple-500 bg-purple-500 dark:border-blue-500 dark:bg-blue-500"
                                : "border-gray-300 dark:border-gray-500"
                            }`}
                          >
                            {token.address && selectedTokens.has(token.address) && (
                              <Check className="w-3 h-3 text-white" />
                            )}
                          </div>
                          {token.logo && (
                            <img
                              src={token.logo}
                              alt={`${token.symbol} logo`}
                              className="w-6 h-6 rounded-full"
                            />
                          )}
                          <div>
                            <p className="font-medium text-gray-800 dark:text-gray-200 text-sm">
                              {token.name}
                            </p>
                            <p className="text-xs text-gray-600 dark:text-gray-400">
                              {token.symbol}
                            </p>
                          </div>
                        </div>
                        {token.address && (
                          <p className="text-xs font-mono text-gray-500 dark:text-gray-400">
                            {shortenAddress(token.address)}
                          </p>
                        )}
                      </div>
                    ))}

                    {popularTokens.length === 0 && (
                      <p className="text-sm text-gray-500 dark:text-gray-400 text-center py-4">
                        No popular tokens available
                      </p>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Divider */}
          <div className="relative">
            <div className="absolute inset-0 flex items-center">
              <div className="w-full border-t border-gray-300 dark:border-gray-600" />
            </div>
            <div className="relative flex justify-center text-sm">
              <span className="px-2 bg-white dark:bg-gray-800 text-gray-500 dark:text-gray-400">
                Or enter address manually
              </span>
            </div>
          </div>

          {/* Manual Address Input */}
          <div className="space-y-2">
            <label
              htmlFor="address"
              className="block text-sm font-medium text-gray-700 dark:text-gray-300"
            >
              Address
            </label>
            <input
              id="address"
              type="text"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              className="w-full rounded-md border-2 border-gray-300 p-2 shadow-sm focus:border-purple-300 focus:ring focus:ring-purple-200 focus:ring-opacity-50 dark:border-gray-600 dark:bg-gray-700 dark:text-white dark:focus:border-blue-300 dark:focus:ring-blue-200"
              placeholder="Enter token contract address..."
            />
          </div>

          {/* Submit Button */}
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
              <p className="text-green-400">Token Successfully Added!</p>
            ) : (
              <button
                type="submit"
                disabled={isSubmitDisabled}
                className="rounded-lg bg-purple-50 px-4 py-2 text-sm font-medium text-purple-600 hover:bg-purple-100 dark:bg-blue-900 dark:text-white dark:hover:bg-blue-800 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {getSubmitButtonText()}
              </button>
            )}
          </div>

          {error && <p className="text-red-500 text-right">{error}</p>}
        </form>
      </div>
    </div>
  )
}
