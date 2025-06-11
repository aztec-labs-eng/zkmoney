import { useState, useCallback } from "react"
import { assert } from "ts-essentials"
import {
  TokenStorage,
  ASSET_CONSTANTS,
  TransactionQueueService,
  TransactionService,
} from "src/backend"
import { TokenInTxService } from "src/types"
import { ContractName, ContractService, DEFAULT_DECIMALS, USDC_DECIMALS } from "@obsidion/kernel"
import { useAssetContext } from "src/contexts"
import { useServiceStatus } from "./useServiceStatus"

export type FaucetAsset = {
  name: string
  symbol: string
  decimals: number
  amount: string
}

export const faucetAssets: FaucetAsset[] = [
  {
    name: "Ethereum",
    symbol: "ETH",
    decimals: DEFAULT_DECIMALS,
    amount: "3",
  },
  {
    name: "Dai Stablecoin",
    symbol: "DAI",
    decimals: 9,
    amount: "1000",
  },
  {
    name: "USD Coin",
    symbol: "USDC",
    decimals: USDC_DECIMALS,
    amount: "1000",
  },
]

// Helper function to get logo for a token symbol
export function getLogoForSymbol(symbol: string): string {
  if (symbol === "ETH") return ASSET_CONSTANTS.ETH.logo
  if (symbol === "DAI") return ASSET_CONSTANTS.DAI.logo
  if (symbol === "USDC") return ASSET_CONSTANTS.USDC.logo
  return ASSET_CONSTANTS.ANY.logo
}

// Helper function to get price for a token symbol
export function getPriceForSymbol(symbol: string): number {
  if (symbol === "ETH") return ASSET_CONSTANTS.ETH.price
  if (symbol === "DAI") return ASSET_CONSTANTS.DAI.price
  if (symbol === "USDC") return ASSET_CONSTANTS.USDC.price
  return ASSET_CONSTANTS.ANY.price
}

export const useFaucet = () => {
  const { tokenService, loadAssets } = useAssetContext()
  const [isProcessing, setIsProcessing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [queueId, setQueueId] = useState<string | null>(null)
  const [success, setSuccess] = useState(false)

  // Use service status to track faucet transactions
  useServiceStatus(tokenService, queueId)

  // Callback for handling faucet requests
  const handleGetFaucet = useCallback(
    async (tokenType: string) => {
      if (!tokenService) {
        setError("Token service not available")
        return false
      }

      setIsProcessing(true)
      setError(null)
      setSuccess(false)

      try {
        console.log("deployAndFaucet...", tokenType)

        const queueService = TransactionQueueService.getInstance()
        const newQueueId = queueService.addToQueue(`Receiving ${tokenType} Faucet Tokens`, 150000)
        setQueueId(newQueueId)

        // Store the last transaction hash for the faucet operations
        const asset = faucetAssets.find((asset) => {
          return asset.symbol === tokenType
        })

        assert(asset, "No Asset found")

        console.log("asset in deployAndFaucet: ", asset)

        const address = await ContractService.getInstance().getContractAddress(
          tokenType as ContractName,
        )

        assert(address, "No address found for the asset")

        const token = {
          address: address.toString(),
          name: asset.name,
          symbol: asset.symbol,
          decimals: asset.decimals,
        }

        try {
          const result = await tokenService.dripToken(token, asset.amount, false)
          const txHash = (await result.txHash).toString()

          // Just add the token globally, no longer to the account specifically
          TokenStorage.addToken(token)

          const receivedTokens: TokenInTxService[] = []
          // Add to list of received tokens
          receivedTokens.push({
            address: token.address,
            name: token.name,
            symbol: token.symbol,
            decimals: token.decimals,
            logo: getLogoForSymbol(token.symbol),
            amount: parseFloat(asset.amount),
            price: getPriceForSymbol(token.symbol),
          })

          // Mark as mining
          queueService.updateStatus(newQueueId, "mining", 80, undefined, txHash)

          // Wait for transaction to complete
          await result.txPromise

          // Update status to completed
          queueService.updateStatus(newQueueId, "success", 100, undefined, txHash)

          // Update transaction with completion information
          TransactionService.updateTransactionCompletion(newQueueId, "success", Date.now())

          if (receivedTokens.length > 0) {
            // Create a transaction record for each token received
            receivedTokens.forEach((token) => {
              if (txHash) {
                TransactionService.addFaucetTransaction(token, "success", txHash, newQueueId)
              }
            })
          }

          setSuccess(true)
          // Refresh assets after successful faucet
          loadAssets(true)
          return true
        } catch (err) {
          // Update status to failed
          queueService.updateStatus(
            newQueueId,
            "failed",
            100,
            err instanceof Error ? err.message : "Failed to get faucet tokens",
          )
          throw err
        }
      } catch (err) {
        console.error("Error in getFaucet:", err)
        setError(err instanceof Error ? err.message : "Failed to get faucet tokens")
        return false
      } finally {
        setIsProcessing(false)
      }
    },
    [tokenService, loadAssets],
  )

  const resetState = useCallback(() => {
    setError(null)
    setSuccess(false)
    setQueueId(null)
  }, [])

  return {
    isProcessing,
    error,
    queueId,
    success,
    handleGetFaucet,
    resetState,
    faucetAssets,
  }
}
