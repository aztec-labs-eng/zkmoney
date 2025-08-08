import {
  ContractName,
  ContractService,
  DEFAULT_DECIMALS,
  Token,
  TokenService,
  USDC_DECIMALS,
} from "@obsidion/sdk"
import { TokenStorage, TransactionQueueService, TransactionService } from "../index"
import { ASSET_CONSTANTS } from "src/utils"
import { TokenInTxService } from "src/types"
import { assert } from "ts-essentials"

export class FaucetService {
  private tokenService: TokenService

  constructor(tokenService: TokenService) {
    this.tokenService = tokenService
  }

  public async getFaucet(tokenType: string): Promise<Token | null> {
    console.log("deployAndFaucet...")

    const queueService = TransactionQueueService.getInstance()
    const queueId = queueService.addToQueue(`Receiving ${tokenType} Faucet Tokens`, 150000)

    // this should be shown after signing
    queueService.updateStatus(queueId, "proving and sending", 40)

    try {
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

      const result = await this.tokenService.dripToken(token, asset.amount, false)
      const txHash = (await result.txHash).toString()

      console.log("TokenStorage.addToken(token)..")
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

      queueService.updateStatus(queueId, "mining", 70)

      await result.txPromise

      // Update queue status to success
      queueService.updateStatus(queueId, "success", 100, undefined, txHash)

      // Get current time for successful completion
      const completionTime = Date.now()

      if (receivedTokens.length > 0) {
        // Create a transaction record for each token received
        receivedTokens.forEach((token) => {
          if (txHash) {
            TransactionService.addFaucetTransaction(token, "success", txHash, queueId)
          }
        })
      }

      // Update transaction timestamp and endTime in account storage
      TransactionService.updateTransactionCompletion(queueId, "success", completionTime)

      return token
    } catch (error) {
      console.error("Error in getFaucet:", error)
      queueService.updateStatus(
        queueId,
        "failed",
        100,
        error instanceof Error ? error.message : "Failed to get faucet tokens",
      )
      return null
    }
  }
}

export type FaucetAsset = {
  name: string
  symbol: string
  decimals: number
  amount: string
}

export const faucetAssets: FaucetAsset[] = [
  {
    name: "WETH",
    symbol: "WETH",
    decimals: DEFAULT_DECIMALS,
    amount: "3",
  },
  {
    name: "DAI",
    symbol: "DAI",
    decimals: 9,
    amount: "1000",
  },
  {
    name: "USDC",
    symbol: "USDC",
    decimals: USDC_DECIMALS,
    amount: "1000",
  },
]

// Helper function to get logo for a token symbol
export function getLogoForSymbol(symbol: string): string {
  if (symbol === "WETH") return ASSET_CONSTANTS.WETH.logo
  if (symbol === "DAI") return ASSET_CONSTANTS.DAI.logo
  if (symbol === "USDC") return ASSET_CONSTANTS.USDC.logo
  return ASSET_CONSTANTS.ANY.logo
}

// Helper function to get price for a token symbol
export function getPriceForSymbol(symbol: string): number {
  if (symbol === "WETH") return ASSET_CONSTANTS.WETH.price
  if (symbol === "DAI") return ASSET_CONSTANTS.DAI.price
  if (symbol === "USDC") return ASSET_CONSTANTS.USDC.price
  return ASSET_CONSTANTS.ANY.price
}
