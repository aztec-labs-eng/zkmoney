import { X, ChevronDown, Check, AlertTriangle } from "lucide-react"
import { useEffect, useState } from "react"
import { ContractService } from "@obsidion/sdk"
import {
  useAssetContext,
  shortenAddress,
  Token,
  TokenStorage,
  faucetAssets,
  getLogoForSymbol,
} from "@obsidion/front-core"

interface AddTokenModalProps {
  opened: boolean
  onClose: () => void
  onSave: (tokenData: { address: string; tokenInfo?: Token }) => Promise<void>
}

export function AddTokenModal(
  { opened, onClose, onSave }: AddTokenModalProps = {
    opened: false,
    onClose: () => {},
    onSave: async () => {},
  },
) {
  const { tokenService } = useAssetContext()
  const [address, setAddress] = useState("")
  const [loading, setLoading] = useState(false)
  const [manualTokenLoading, setManualTokenLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [warning, setWarning] = useState<string | null>(null)
  const [success, setSuccess] = useState<boolean>(false)
  const [popularTokens, setPopularTokens] = useState<Token[]>([])
  const [popularTokensLoading, setPopularTokensLoading] = useState(false)
  const [selectedTokens, setSelectedTokens] = useState<Set<string>>(new Set())
  const [isDropdownOpen, setIsDropdownOpen] = useState(false)
  const [manualTokens, setManualTokens] = useState<Set<string>>(new Set())
  const [manualTokensInfo, setManualTokensInfo] = useState<Map<string, Token>>(new Map())
  const [debounceTimeout, setDebounceTimeout] = useState<NodeJS.Timeout | null>(null)

  // Helper function to check if a token already exists in storage
  const isTokenAlreadyAdded = async (address: string): Promise<boolean> => {
    const existingTokens = await TokenStorage.get().getTokens()
    return existingTokens.some((token) => token.address.toLowerCase() === address.toLowerCase())
  }

  // Cleanup timeout on unmount
  useEffect(() => {
    return () => {
      if (debounceTimeout) {
        clearTimeout(debounceTimeout)
      }
    }
  }, [debounceTimeout])

  // Load popular assets with their addresses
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
        console.error("Failed to load popular assets:", error)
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
        setManualTokens(new Set())
        setManualTokensInfo(new Map())
        setError(null)
        setWarning(null)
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
      const tokensToAdd: { address: string; tokenInfo?: Token }[] = []
      const skippedTokens: string[] = []

      // Add selected popular assets (they already have token info)
      if (selectedTokens.size > 0) {
        for (const address of Array.from(selectedTokens)) {
          if (await isTokenAlreadyAdded(address)) {
            skippedTokens.push(address)
          } else {
            const popularToken = popularTokens.find((t) => t.address === address)
            tokensToAdd.push({
              address,
              tokenInfo: popularToken
                ? {
                    address,
                    name: popularToken.name,
                    symbol: popularToken.symbol,
                    decimals: popularToken.decimals,
                  }
                : undefined,
            })
          }
        }
      }

      // Add manual tokens (they have fetched token info)
      if (manualTokens.size > 0) {
        for (const address of Array.from(manualTokens)) {
          if (await isTokenAlreadyAdded(address)) {
            skippedTokens.push(address)
          } else {
            const tokenInfo = manualTokensInfo.get(address)
            tokensToAdd.push({
              address,
              tokenInfo,
            })
          }
        }
      }

      // Add current manual address if provided and not already in manual tokens
      if (address.trim() && !manualTokens.has(address.trim())) {
        if (await isTokenAlreadyAdded(address.trim())) {
          skippedTokens.push(address.trim())
        } else {
          tokensToAdd.push({
            address: address.trim(),
            tokenInfo: undefined, // This will need to be fetched
          })
        }
      }

      if (tokensToAdd.length === 0 && skippedTokens.length === 0 && manualTokens.size === 0) {
        setError("Please select popular assets or enter an address")
        return
      }

      if (tokensToAdd.length === 0 && skippedTokens.length > 0) {
        setError("All selected tokens have already been added to your wallet")
        return
      }

      // Add assets one by one
      for (const tokenData of tokensToAdd) {
        await onSave(tokenData)
      }

      // Show success message with info about skipped tokens
      if (skippedTokens.length > 0) {
        console.log(
          `Skipped ${skippedTokens.length} token(s) that were already added:`,
          skippedTokens,
        )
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

  const handleAddManualToken = async (addressToAdd?: string) => {
    const trimmedAddress = (addressToAdd || address).trim()
    if (trimmedAddress && !manualTokens.has(trimmedAddress)) {
      try {
        setManualTokenLoading(true)
        setError(null)
        setWarning(null)

        // Check if token already exists in storage
        if (await isTokenAlreadyAdded(trimmedAddress)) {
          setWarning("This token is already in your wallet!")
          return
        }

        if (!tokenService) {
          setError("Token service not available")
          return
        }

        const tokenInfo = await tokenService.fetchTokenInformation(trimmedAddress)

        if (!tokenInfo) {
          setError("Token information not found for this address")
          return
        }

        const newManualTokens = new Set(manualTokens)
        newManualTokens.add(trimmedAddress)
        setManualTokens(newManualTokens)

        const newManualTokensInfo = new Map(manualTokensInfo)
        newManualTokensInfo.set(trimmedAddress, {
          address: trimmedAddress,
          name: tokenInfo.name,
          symbol: tokenInfo.symbol,
          decimals: tokenInfo.decimals,
        })
        setManualTokensInfo(newManualTokensInfo)

        setAddress("")
      } catch (error: any) {
        console.error("Error fetching token information:", error)
        setError(error.message || "Failed to fetch token information")
      } finally {
        setManualTokenLoading(false)
      }
    }
  }

  const handleRemoveManualToken = (tokenAddress: string) => {
    const newManualTokens = new Set(manualTokens)
    newManualTokens.delete(tokenAddress)
    setManualTokens(newManualTokens)

    const newManualTokensInfo = new Map(manualTokensInfo)
    newManualTokensInfo.delete(tokenAddress)
    setManualTokensInfo(newManualTokensInfo)
  }

  const handleAddressKeyPress = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault()
      handleAddManualToken()
    }
  }

  const handleAddressChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value
    setAddress(value)
    setError(null)
    setWarning(null)

    // Clear previous timeout
    if (debounceTimeout) {
      clearTimeout(debounceTimeout)
    }

    // Auto-trigger token fetch when address looks valid (basic validation)
    const trimmedValue = value.trim()
    if (trimmedValue.length > 10 && !manualTokens.has(trimmedValue)) {
      // Debounce the call to avoid too many requests
      const timeoutId = setTimeout(() => {
        handleAddManualToken(trimmedValue)
      }, 500)
      setDebounceTimeout(timeoutId)
    }
  }

  const getSelectedTokensDisplay = () => {
    const totalSelected = selectedTokens.size + manualTokens.size
    if (totalSelected === 0) return "Select popular assets"
    return `${totalSelected} asset${totalSelected > 1 ? "s" : ""} selected`
  }

  const getSubmitButtonText = () => {
    const hasSelectedTokens = selectedTokens.size > 0
    const hasManualTokens = manualTokens.size > 0
    const hasManualAddress = address.trim().length > 0

    if ((hasSelectedTokens || hasManualTokens) && hasManualAddress) {
      return `Import Assets`
    } else if (hasSelectedTokens || hasManualTokens) {
      const totalTokens = selectedTokens.size + manualTokens.size
      return `Import Asset${totalTokens > 1 ? "s" : ""}`
    } else if (hasManualAddress) {
      return "Import Asset"
    } else {
      return "Import Asset"
    }
  }

  const isSubmitDisabled =
    (selectedTokens.size === 0 && manualTokens.size === 0 && !address.trim()) || manualTokenLoading

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50"
      onClick={loading || manualTokenLoading ? undefined : onClose}
    >
      <div
        className="w-full max-w-[600px] rounded-lg bg-white p-6 shadow-xl dark:bg-gray-800 max-h-[80vh] overflow-y-auto transition-all duration-300 ease-in-out"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-6 flex items-center justify-between">
          <h2 className="text-xl font-bold text-gray-900 dark:text-white">Import Assets</h2>
          <button
            onClick={onClose}
            className="text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200"
          >
            <X className="h-6 w-6" />
            <span className="sr-only">Close</span>
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-6 transition-all duration-500 ease-in-out">
          {/* Popular Assets Dropdown */}
          <div className="space-y-3">
            <h3 className="text-lg font-semibold text-gray-800 dark:text-gray-200">
              Popular Assets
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
                    {popularTokens.map((token) => {
                      const isAlreadyAdded = token.address
                        ? isTokenAlreadyAdded(token.address)
                        : false
                      const isSelected = token.address && selectedTokens.has(token.address)

                      return (
                        <div
                          key={token.symbol}
                          onClick={() => {
                            if (!isAlreadyAdded && token.address) {
                              handleTokenToggle(token.address)
                            }
                          }}
                          className={`flex items-center justify-between p-3 transition-colors ${
                            isAlreadyAdded
                              ? "bg-gray-100 dark:bg-gray-700 cursor-not-allowed opacity-60"
                              : "hover:bg-gray-50 dark:hover:bg-gray-600 cursor-pointer"
                          }`}
                        >
                          <div className="flex items-center gap-3">
                            <div
                              className={`w-5 h-5 rounded border-2 flex items-center justify-center ${
                                isAlreadyAdded
                                  ? "border-gray-300 bg-gray-200 dark:border-gray-500 dark:bg-gray-600"
                                  : isSelected
                                  ? "border-purple-500 bg-purple-500 dark:border-blue-500 dark:bg-blue-500"
                                  : "border-gray-300 dark:border-gray-500"
                              }`}
                            >
                              {isAlreadyAdded ? (
                                <span className="text-xs text-gray-500 dark:text-gray-400">✓</span>
                              ) : (
                                isSelected && <Check className="w-3 h-3 text-white" />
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
                              <p
                                className={`font-medium text-sm ${
                                  isAlreadyAdded
                                    ? "text-gray-500 dark:text-gray-400"
                                    : "text-gray-800 dark:text-gray-200"
                                }`}
                              >
                                {token.name}
                              </p>
                              <p
                                className={`text-xs ${
                                  isAlreadyAdded
                                    ? "text-gray-400 dark:text-gray-500"
                                    : "text-gray-600 dark:text-gray-400"
                                }`}
                              >
                                {isAlreadyAdded ? "Already Added" : token.symbol}
                              </p>
                            </div>
                          </div>
                          {token.address && (
                            <p className="text-xs font-mono text-gray-500 dark:text-gray-400">
                              {shortenAddress(token.address)}
                            </p>
                          )}
                        </div>
                      )
                    })}

                    {popularTokens.length === 0 && (
                      <p className="text-sm text-gray-500 dark:text-gray-400 text-center py-4">
                        No popular assets available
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
              onChange={handleAddressChange}
              onKeyDown={handleAddressKeyPress}
              className="w-full rounded-md border-2 border-gray-300 p-2 shadow-sm focus:border-purple-300 focus:ring focus:ring-purple-200 focus:ring-opacity-50 dark:border-gray-600 dark:bg-gray-700 dark:text-white dark:focus:border-blue-300 dark:focus:ring-blue-200"
              placeholder="Enter asset contract address..."
              disabled={manualTokenLoading}
            />
            {manualTokenLoading && (
              <div className="flex items-center gap-2 text-sm text-gray-600 dark:text-gray-400">
                <div className="w-4 h-4 border-t-2 border-b-2 border-purple-500 dark:border-blue-500 rounded-full animate-spin" />
                <span>Fetching token information...</span>
              </div>
            )}
          </div>

          {/* Selected Assets List */}
          {(selectedTokens.size > 0 || manualTokens.size > 0) && (
            <div className="space-y-2 animate-in slide-in-from-top-2 fade-in duration-300">
              <h4 className="text-sm font-medium text-gray-700 dark:text-gray-300">
                Selected Assets:
              </h4>
              <div className="space-y-2">
                {/* Popular Tokens */}
                {popularTokens
                  .filter((token) => token.address && selectedTokens.has(token.address))
                  .map((token) => (
                    <div
                      key={token.address}
                      className="flex items-center justify-between p-2 bg-gray-50 dark:bg-gray-600 rounded-lg animate-in slide-in-from-left-1 fade-in duration-200"
                    >
                      <div className="flex items-center gap-3">
                        {token.logo && (
                          <img
                            src={token.logo}
                            alt={`${token.symbol} logo`}
                            className="w-5 h-5 rounded-full"
                          />
                        )}
                        <div>
                          <p className="font-medium text-gray-800 dark:text-gray-200 text-sm">
                            {token.name}
                          </p>
                          <p className="text-xs text-gray-600 dark:text-gray-400">{token.symbol}</p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <p className="text-xs font-mono text-gray-500 dark:text-gray-400">
                          {token.address && shortenAddress(token.address)}
                        </p>
                        <button
                          type="button"
                          onClick={() => token.address && handleTokenToggle(token.address)}
                          className="text-red-500 hover:text-red-700 dark:text-red-400 dark:hover:text-red-300 transition-colors duration-150"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  ))}

                {/* Manual Tokens */}
                {Array.from(manualTokens).map((tokenAddress) => {
                  const tokenInfo = manualTokensInfo.get(tokenAddress)
                  return (
                    <div
                      key={tokenAddress}
                      className="flex items-center justify-between p-2 bg-gray-50 dark:bg-gray-600 rounded-lg animate-in slide-in-from-left-1 fade-in duration-200"
                    >
                      <div className="flex items-center gap-3">
                        <div className="w-5 h-5 rounded-full bg-gray-300 dark:bg-gray-500 flex items-center justify-center">
                          <span className="text-xs font-bold text-gray-600 dark:text-gray-300">
                            {tokenInfo?.symbol?.charAt(0) || "?"}
                          </span>
                        </div>
                        <div>
                          <p className="font-medium text-gray-800 dark:text-gray-200 text-sm">
                            {tokenInfo?.name || "Manual Token"}
                          </p>
                          <p className="text-xs text-gray-600 dark:text-gray-400">
                            {tokenInfo?.symbol || shortenAddress(tokenAddress)}
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <p className="text-xs font-mono text-gray-500 dark:text-gray-400">
                          {shortenAddress(tokenAddress)}
                        </p>
                        <button
                          type="button"
                          onClick={() => handleRemoveManualToken(tokenAddress)}
                          className="text-red-500 hover:text-red-700 dark:text-red-400 dark:hover:text-red-300 transition-colors duration-150"
                        >
                          <X className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {/* Submit Button */}
          <div
            className={`mt-6 flex justify-end items-center space-x-4 ${
              loading || manualTokenLoading ? "mr-6" : ""
            }`}
          >
            {success !== true && (
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg px-4 py-2 text-sm font-medium text-purple-600 hover:bg-purple-50 dark:text-blue-400 dark:hover:bg-blue-900"
              >
                Cancel
              </button>
            )}
            {loading || manualTokenLoading ? (
              <div className="w-4 h-4 p-2 border-t-2 border-b-2 border-purple-500 dark:border-blue-500 rounded-full animate-spin" />
            ) : success === true ? (
              <p className="text-green-400">Asset Successfully Added!</p>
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
          {warning && (
            <div className="flex items-center gap-2 p-3 bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800 rounded-lg">
              <AlertTriangle className="w-4 h-4 text-yellow-600 dark:text-yellow-400 flex-shrink-0" />
              <p className="text-sm text-yellow-800 dark:text-yellow-200">{warning}</p>
            </div>
          )}
        </form>
      </div>
    </div>
  )
}
