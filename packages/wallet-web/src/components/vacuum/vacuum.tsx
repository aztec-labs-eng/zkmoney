import React, { useState, useEffect } from "react"
import { ConnectButton } from "@rainbow-me/rainbowkit"
import { useAccount, useBalance, useSendTransaction, useSwitchChain } from "wagmi"
import { formatEther, formatUnits, parseUnits } from "viem"
import { GoldrushTokenBalances } from "./goldrush"
import { RelaySwapService, CHAIN_IDS } from "./relay"
import {
  buildRelayExecutionPlan,
  groupTransactionsByChain,
  getChainNameFromId,
  calculateTotalGasCost,
  type RelayTransactionRequest,
  type RelayExecutionPlan,
} from "./relayTransactions"

interface ChainSelection {
  chainName: string
  selected: boolean
  amount: string
  maxAmount: string
  usdValue: string
}

export const Vacuum: React.FC = () => {
  const { address, isConnected, chainId: currentChainId } = useAccount()
  const { data: balance } = useBalance({
    address: address,
  })
  const { sendTransaction } = useSendTransaction()
  const { switchChain } = useSwitchChain()

  const [multiChainData, setMultiChainData] = useState<any>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [destinationChain, setDestinationChain] = useState<number>(8453) // Default to Base
  const [chainSelections, setChainSelections] = useState<ChainSelection[]>([])
  const [consolidating, setConsolidating] = useState(false)
  const [consolidationQuote, setConsolidationQuote] = useState<any>(null)
  const [executionPlan, setExecutionPlan] = useState<RelayExecutionPlan | null>(null)
  const [executing, setExecuting] = useState(false)
  const [currentTxIndex, setCurrentTxIndex] = useState(0)
  const [completedTxs, setCompletedTxs] = useState<string[]>([])

  // Clear data when wallet disconnects
  useEffect(() => {
    if (!isConnected) {
      setMultiChainData(null)
      setError(null)
      setChainSelections([])
      setConsolidationQuote(null)
      setExecutionPlan(null)
      setCompletedTxs([])
      setCurrentTxIndex(0)
    }
  }, [isConnected])

  // Update chain selections when USDC data is loaded
  useEffect(() => {
    if (multiChainData?.items) {
      const selections: ChainSelection[] = multiChainData.items
        .filter((chainData: any) => chainData.items?.length > 0)
        .map((chainData: any) => {
          const usdcToken = chainData.items[0] // Should only be USDC
          return {
            chainName: chainData.chain_name,
            selected: false,
            amount: "",
            maxAmount: usdcToken.balance || "0",
            usdValue: usdcToken.quote || "0",
          }
        })
      setChainSelections(selections)
    }
  }, [multiChainData])

  // Build execution plan when quote is received
  useEffect(() => {
    if (consolidationQuote) {
      try {
        const plan = buildRelayExecutionPlan(consolidationQuote)
        setExecutionPlan(plan)
      } catch (err) {
        console.error("Error building execution plan:", err)
        setError("Failed to parse consolidation quote")
      }
    }
  }, [consolidationQuote])

  const fetchMultiChainBalances = async () => {
    if (!address) return

    setLoading(true)
    setError(null)

    try {
      const data = await GoldrushTokenBalances(address)
      setMultiChainData(data)
    } catch (err) {
      setError("Failed to fetch multi-chain balances")
      console.error("Error fetching balances:", err)
    } finally {
      setLoading(false)
    }
  }

  const handleChainSelectionChange = (
    index: number,
    field: "selected" | "amount",
    value: boolean | string,
  ) => {
    setChainSelections((prev) => {
      const updated = [...prev]
      if (field === "selected") {
        updated[index].selected = value as boolean
        if (!value) updated[index].amount = "" // Clear amount if deselected
      } else {
        updated[index].amount = value as string
      }
      return updated
    })
  }

  const handleMaxClick = (index: number) => {
    setChainSelections((prev) => {
      const updated = [...prev]
      updated[index].amount = updated[index].maxAmount
      return updated
    })
  }

  const getConsolidationQuote = async () => {
    if (!address) return

    const selectedChains = chainSelections.filter(
      (chain) => chain.selected && parseFloat(chain.amount) > 0,
    )

    if (selectedChains.length === 0) {
      setError("Please select at least one chain and amount to consolidate")
      return
    }

    setConsolidating(true)
    setError(null)

    try {
      const origins = selectedChains.map((chain) => ({
        chainName: chain.chainName,
        amount: RelaySwapService.parseUsdcAmount(chain.amount),
      }))

      const swapRequest = RelaySwapService.buildSwapRequest(address, destinationChain, origins)

      console.log("Swap request:", swapRequest)
      const quote = await RelaySwapService.getSwapQuote(swapRequest)
      setConsolidationQuote(quote)
    } catch (err) {
      setError("Failed to get consolidation quote")
      console.error("Error getting quote:", err)
    } finally {
      setConsolidating(false)
    }
  }

  const executeNextTransaction = async () => {
    if (!executionPlan || !executionPlan.transactions[currentTxIndex]) return

    const tx = executionPlan.transactions[currentTxIndex]

    try {
      setExecuting(true)

      // Switch to the correct chain if needed
      if (currentChainId !== tx.chainId) {
        await switchChain({ chainId: tx.chainId })
        // Wait a bit for chain switch to complete
        await new Promise((resolve) => setTimeout(resolve, 1000))
      }

      // Send the transaction
      const result = await sendTransaction({
        to: tx.to,
        data: tx.data,
        value: tx.value,
        gas: tx.gas,
        maxFeePerGas: tx.maxFeePerGas,
        maxPriorityFeePerGas: tx.maxPriorityFeePerGas,
      })

      // Mark transaction as completed - use request ID as identifier
      const txIdentifier =
        typeof result === "string" ? result : tx.requestId || `tx-${currentTxIndex}`
      setCompletedTxs((prev) => [...prev, txIdentifier])
      setCurrentTxIndex((prev) => prev + 1)
    } catch (err) {
      console.error("Transaction failed:", err)
      setError(`Transaction failed: ${err instanceof Error ? err.message : "Unknown error"}`)
    } finally {
      setExecuting(false)
    }
  }

  const resetExecution = () => {
    setConsolidationQuote(null)
    setExecutionPlan(null)
    setCurrentTxIndex(0)
    setCompletedTxs([])
    setExecuting(false)
  }

  const availableDestinationChains = [
    { id: 1, name: "Ethereum" },
    { id: 137, name: "Polygon" },
    { id: 10, name: "Optimism" },
    { id: 42161, name: "Arbitrum" },
    { id: 8453, name: "Base" },
  ]

  const totalSelectedAmount = chainSelections
    .filter((chain) => chain.selected && parseFloat(chain.amount) > 0)
    .reduce((sum, chain) => sum + parseFloat(chain.amount), 0)

  const totalSelectedUsdValue = chainSelections
    .filter((chain) => chain.selected && parseFloat(chain.amount) > 0)
    .reduce((sum, chain) => {
      const ratio = parseFloat(chain.amount) / parseFloat(chain.maxAmount || "1")
      return sum + parseFloat(chain.usdValue) * ratio
    }, 0)

  const isExecutionComplete = executionPlan && currentTxIndex >= executionPlan.transactions.length
  const gasBreakdown = executionPlan ? calculateTotalGasCost(executionPlan.transactions) : null

  return (
    <div className="flex flex-col h-full bg-gradient-to-br from-gray-50 to-gray-100 dark:from-gray-900 dark:to-gray-800">
      <div className="flex-1 p-6">
        <div className="max-w-4xl mx-auto">
          {/* Header */}
          <div className="mb-8">
            <h1 className="text-3xl font-bold text-gray-900 dark:text-white mb-2">USDC Vacuum</h1>
            <p className="text-gray-600 dark:text-gray-400">
              Consolidate your USDC across multiple chains into one destination
            </p>
          </div>

          {/* Connection Card */}
          <div className="bg-white dark:bg-gray-800 rounded-lg shadow-lg p-6 mb-6">
            <div className="flex flex-col items-center space-y-4">
              <div className="text-center">
                <h2 className="text-xl font-semibold text-gray-900 dark:text-white mb-2">
                  Wallet Connection
                </h2>
                <p className="text-gray-600 dark:text-gray-400 mb-4">
                  Connect your Ethereum wallet to access vacuum features
                </p>
              </div>

              <ConnectButton
                accountStatus={{
                  smallScreen: "avatar",
                  largeScreen: "full",
                }}
                chainStatus={{
                  smallScreen: "icon",
                  largeScreen: "full",
                }}
                showBalance={{
                  smallScreen: false,
                  largeScreen: true,
                }}
              />
            </div>
          </div>

          {/* Wallet Info Card - Only show when connected */}
          {isConnected && address && (
            <div className="bg-white dark:bg-gray-800 rounded-lg shadow-lg p-6 mb-6">
              <h3 className="text-lg font-semibold text-gray-900 dark:text-white mb-4">
                Wallet Information
              </h3>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="bg-gray-50 dark:bg-gray-700 rounded-lg p-4">
                  <label className="text-sm font-medium text-gray-600 dark:text-gray-400">
                    Address
                  </label>
                  <p className="text-sm font-mono text-gray-900 dark:text-white break-all">
                    {address}
                  </p>
                </div>

                {balance && (
                  <div className="bg-gray-50 dark:bg-gray-700 rounded-lg p-4">
                    <label className="text-sm font-medium text-gray-600 dark:text-gray-400">
                      ETH Balance
                    </label>
                    <p className="text-sm font-semibold text-gray-900 dark:text-white">
                      {parseFloat(formatEther(balance.value)).toFixed(4)} ETH
                    </p>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* USDC Discovery */}
          {isConnected && (
            <div className="bg-white dark:bg-gray-800 rounded-lg shadow-lg p-6 mb-6">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-lg font-semibold text-gray-900 dark:text-white">
                  Step 1: Discover USDC Balances
                </h3>
                <button
                  onClick={fetchMultiChainBalances}
                  disabled={loading}
                  className="px-4 py-2 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-300 text-white rounded-lg text-sm transition-colors"
                >
                  {loading ? "Loading..." : "Scan for USDC"}
                </button>
              </div>

              {!multiChainData && !loading && !error && (
                <div className="text-center py-8">
                  <div className="w-16 h-16 bg-gray-100 dark:bg-gray-700 rounded-full flex items-center justify-center mx-auto mb-4">
                    <svg
                      className="w-8 h-8 text-gray-400 dark:text-gray-500"
                      fill="none"
                      stroke="currentColor"
                      viewBox="0 0 24 24"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth={2}
                        d="M13 10V3L4 14h7v7l9-11h-7z"
                      />
                    </svg>
                  </div>
                  <p className="text-gray-600 dark:text-gray-400 mb-4">
                    Click "Scan for USDC" to find your USDC holdings across chains
                  </p>
                  <p className="text-sm text-gray-500 dark:text-gray-500">
                    This will check for USDC on Ethereum, Polygon, Optimism, Arbitrum, and Base
                  </p>
                </div>
              )}

              {loading && (
                <div className="text-center py-8">
                  <div className="w-8 h-8 border-2 border-blue-600 border-t-transparent rounded-full animate-spin mx-auto mb-4"></div>
                  <p className="text-gray-600 dark:text-gray-400">Scanning for USDC...</p>
                </div>
              )}

              {error && (
                <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg p-4">
                  <p className="text-red-600 dark:text-red-400">{error}</p>
                </div>
              )}

              {multiChainData && !loading && (
                <div className="space-y-3">
                  {multiChainData.items?.map((chainData: any, index: number) => (
                    <div
                      key={index}
                      className="border border-gray-200 dark:border-gray-700 rounded-lg p-4"
                    >
                      <div className="flex items-center justify-between">
                        <h4 className="font-semibold text-gray-900 dark:text-white">
                          {chainData.chain_name}
                        </h4>
                        {chainData.hasError ? (
                          <span className="text-red-500 text-sm">Error loading</span>
                        ) : chainData.items?.length > 0 ? (
                          <div className="text-right">
                            <p className="font-semibold text-gray-900 dark:text-white">
                              {parseFloat(chainData.items[0].balance || "0").toLocaleString()} USDC
                            </p>
                            <p className="text-sm text-green-600 dark:text-green-400">
                              ${parseFloat(chainData.items[0].quote || "0").toLocaleString()}
                            </p>
                          </div>
                        ) : (
                          <span className="text-gray-500 text-sm">No USDC</span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Consolidation Setup */}
          {chainSelections.length > 0 && !executionPlan && (
            <div className="bg-white dark:bg-gray-800 rounded-lg shadow-lg p-6 mb-6">
              <h3 className="text-lg font-semibold text-gray-900 dark:text-white mb-4">
                Step 2: Configure Consolidation
              </h3>

              {/* Destination Chain Selection */}
              <div className="mb-6">
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                  Destination Chain
                </label>
                <select
                  value={destinationChain}
                  onChange={(e) => setDestinationChain(Number(e.target.value))}
                  className="w-full p-3 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                >
                  {availableDestinationChains.map((chain) => (
                    <option key={chain.id} value={chain.id}>
                      {chain.name}
                    </option>
                  ))}
                </select>
              </div>

              {/* Source Chain Selection */}
              <div className="mb-6">
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">
                  Select Chains and Amounts to Move
                </label>
                <div className="space-y-3">
                  {chainSelections.map((chain, index) => (
                    <div
                      key={chain.chainName}
                      className="border border-gray-200 dark:border-gray-600 rounded-lg p-4"
                    >
                      <div className="flex items-center space-x-4">
                        <input
                          type="checkbox"
                          checked={chain.selected}
                          onChange={(e) =>
                            handleChainSelectionChange(index, "selected", e.target.checked)
                          }
                          className="w-4 h-4 text-blue-600"
                        />
                        <div className="flex-1">
                          <div className="flex items-center justify-between mb-2">
                            <span className="font-medium text-gray-900 dark:text-white">
                              {chain.chainName}
                            </span>
                            <span className="text-sm text-gray-500 dark:text-gray-400">
                              Available: {formatUnits(BigInt(chain.maxAmount), 6)} USDC
                            </span>
                          </div>
                          {chain.selected && (
                            <div className="flex items-center space-x-2">
                              <input
                                type="number"
                                value={chain.amount}
                                onChange={(e) =>
                                  handleChainSelectionChange(index, "amount", e.target.value)
                                }
                                placeholder="Amount to move"
                                max={chain.maxAmount}
                                min="0"
                                step="0.01"
                                className="flex-1 p-2 border border-gray-300 dark:border-gray-600 rounded bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                              />
                              <button
                                onClick={() => handleMaxClick(index)}
                                className="px-3 py-2 bg-gray-200 dark:bg-gray-600 text-gray-700 dark:text-gray-300 rounded text-sm hover:bg-gray-300 dark:hover:bg-gray-500"
                              >
                                Max
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Summary */}
              {totalSelectedAmount > 0 && (
                <div className="bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-lg p-4 mb-4">
                  <h4 className="font-semibold text-blue-900 dark:text-blue-100 mb-2">
                    Consolidation Summary
                  </h4>
                  <p className="text-blue-800 dark:text-blue-200">
                    Moving {totalSelectedAmount.toLocaleString()} USDC (~$
                    {totalSelectedUsdValue.toLocaleString()}) to{" "}
                    {RelaySwapService.getChainName(destinationChain)}
                  </p>
                </div>
              )}

              <button
                onClick={getConsolidationQuote}
                disabled={consolidating || totalSelectedAmount === 0}
                className="w-full py-3 bg-green-600 hover:bg-green-700 disabled:bg-gray-300 text-white rounded-lg font-medium transition-colors"
              >
                {consolidating ? "Getting Quote..." : "Get Consolidation Quote"}
              </button>
            </div>
          )}

          {/* Execution Plan */}
          {executionPlan && (
            <div className="bg-white dark:bg-gray-800 rounded-lg shadow-lg p-6">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-lg font-semibold text-gray-900 dark:text-white">
                  Step 3: Execute Consolidation
                </h3>
                <button
                  onClick={resetExecution}
                  className="px-3 py-1 text-sm bg-gray-200 dark:bg-gray-600 text-gray-700 dark:text-gray-300 rounded hover:bg-gray-300 dark:hover:bg-gray-500"
                >
                  Reset
                </button>
              </div>

              {/* Quote Summary */}
              <div className="bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 rounded-lg p-4 mb-6">
                <h4 className="font-semibold text-green-900 dark:text-green-100 mb-2">
                  Consolidation Summary
                </h4>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-sm">
                  <div>
                    <span className="text-green-800 dark:text-green-200">Input: </span>
                    <span className="font-semibold">{executionPlan.summary.totalInput} USDC</span>
                  </div>
                  <div>
                    <span className="text-green-800 dark:text-green-200">Output: </span>
                    <span className="font-semibold">{executionPlan.summary.totalOutput} USDC</span>
                  </div>
                  <div>
                    <span className="text-green-800 dark:text-green-200">Impact: </span>
                    <span className="font-semibold">{executionPlan.summary.totalImpact}</span>
                  </div>
                  <div>
                    <span className="text-green-800 dark:text-green-200">Time: </span>
                    <span className="font-semibold">~{executionPlan.summary.timeEstimate}s</span>
                  </div>
                </div>
              </div>

              {/* Fees Breakdown */}
              <div className="mb-6">
                <h4 className="font-semibold text-gray-900 dark:text-white mb-3">Fees Breakdown</h4>
                <div className="grid grid-cols-2 md:grid-cols-3 gap-3 text-sm">
                  <div className="bg-gray-50 dark:bg-gray-700 rounded p-3">
                    <span className="text-gray-600 dark:text-gray-400">Gas: </span>
                    <span className="font-semibold">{executionPlan.totalFees.gas} ETH</span>
                  </div>
                  <div className="bg-gray-50 dark:bg-gray-700 rounded p-3">
                    <span className="text-gray-600 dark:text-gray-400">Relayer: </span>
                    <span className="font-semibold">{executionPlan.totalFees.relayer} USDC</span>
                  </div>
                  <div className="bg-gray-50 dark:bg-gray-700 rounded p-3">
                    <span className="text-gray-600 dark:text-gray-400">Service: </span>
                    <span className="font-semibold">
                      {executionPlan.totalFees.relayerService} USDC
                    </span>
                  </div>
                </div>
              </div>

              {/* Transaction List */}
              <div className="mb-6">
                <h4 className="font-semibold text-gray-900 dark:text-white mb-3">
                  Transactions ({executionPlan.transactions.length})
                </h4>
                <div className="space-y-3">
                  {executionPlan.transactions.map((tx, index) => (
                    <div
                      key={index}
                      className={`border rounded-lg p-3 ${
                        index < currentTxIndex
                          ? "border-green-200 bg-green-50 dark:border-green-800 dark:bg-green-900/20"
                          : index === currentTxIndex
                          ? "border-blue-200 bg-blue-50 dark:border-blue-800 dark:bg-blue-900/20"
                          : "border-gray-200 bg-gray-50 dark:border-gray-600 dark:bg-gray-700"
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <div>
                          <span className="font-medium">
                            {index + 1}. {getChainNameFromId(tx.chainId)}
                          </span>
                          {index < currentTxIndex && (
                            <span className="ml-2 text-green-600 text-sm">✓ Complete</span>
                          )}
                          {index === currentTxIndex && (
                            <span className="ml-2 text-blue-600 text-sm">→ Current</span>
                          )}
                        </div>
                        <div className="text-sm text-gray-600 dark:text-gray-400">
                          Gas: {tx.gas?.toString() || "Unknown"}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Execution Controls */}
              {!isExecutionComplete ? (
                <div className="text-center">
                  <p className="text-gray-600 dark:text-gray-400 mb-4">
                    Ready to execute transaction {currentTxIndex + 1} of{" "}
                    {executionPlan.transactions.length} on{" "}
                    {getChainNameFromId(executionPlan.transactions[currentTxIndex]?.chainId)}
                  </p>
                  <button
                    onClick={executeNextTransaction}
                    disabled={executing}
                    className="px-6 py-3 bg-blue-600 hover:bg-blue-700 disabled:bg-blue-300 text-white rounded-lg font-medium transition-colors"
                  >
                    {executing ? "Executing..." : `Execute Transaction ${currentTxIndex + 1}`}
                  </button>
                </div>
              ) : (
                <div className="text-center">
                  <div className="w-16 h-16 bg-green-100 dark:bg-green-900/20 rounded-full flex items-center justify-center mx-auto mb-4">
                    <svg
                      className="w-8 h-8 text-green-600"
                      fill="none"
                      stroke="currentColor"
                      viewBox="0 0 24 24"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth={2}
                        d="M5 13l4 4L19 7"
                      />
                    </svg>
                  </div>
                  <h4 className="text-lg font-semibold text-green-600 dark:text-green-400 mb-2">
                    Consolidation Complete!
                  </h4>
                  <p className="text-gray-600 dark:text-gray-400 mb-4">
                    All transactions have been executed successfully. Your USDC is now consolidated
                    on {getChainNameFromId(destinationChain)}.
                  </p>
                  <button
                    onClick={resetExecution}
                    className="px-4 py-2 bg-green-600 hover:bg-green-700 text-white rounded-lg transition-colors"
                  >
                    Start New Consolidation
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
