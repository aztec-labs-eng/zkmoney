import { AccountWallet, AztecAddress } from "@aztec/aztec.js"
import { assert } from "ts-essentials"
import { daiLogo, ethLogo, unknownLogo, usdcLogo } from "src/assets"
import { compAddrToAztecAddr, getObsidionDeployer } from "src/utils"
import {
  TokenService,
  AccountStorage,
  NetworkStorage,
  AddressStorage,
  NETWORK,
  TokenStorage,
} from "./index"
import { AccountState, Token, TokenInTxService } from "src/types"

// Define a type for the result of faucet operations
export type FaucetResult = {
  success: boolean
  tokens: TokenInTxService[]
  txHash?: string
  error?: string
}

export class FaucetService {
  private tokenService: TokenService

  constructor(tokenService: TokenService) {
    this.tokenService = tokenService
  }

  public async deployAndFaucet(): Promise<FaucetResult> {
    console.log("deployAndFaucet...")
    try {
      const currentAccount = AccountStorage.getCurrentAccount()
      assert(currentAccount, "No account selected")

      const faucetAssets = getFaucetAssets()

      // Instead of using account.tokens.length, get the total number of tokens
      const tokenCount = TokenStorage.getTokens().length
      const id = tokenCount
      assert(id <= faucetAssets.length, "No more tokens to deploy")

      const tokens = TokenStorage.getTokens()
      console.log("tokens in deployAndFaucet: ", tokens)

      const testAcc = await getObsidionDeployer(this.tokenService.pxe)
      const receivedTokens: TokenInTxService[] = []

      // Store the last transaction hash for the faucet operations
      let lastTxHash: string | undefined

      if (tokens.length === 0) {
        if (NetworkStorage.isProd()) {
          // Fetch the address from the server
          const fetchedTokenAddresses = await AddressStorage.getTokenAddresses()
          console.log("fetchedTokenAddresses in deployAndFaucet: ", fetchedTokenAddresses)
          if (fetchedTokenAddresses) {
            const tokenPromises = Object.entries(fetchedTokenAddresses).map(
              async ([symbol, address]) => {
                console.log("symbol in deployAndFaucet: ", symbol, "address: ", address)
                // temp measure to skip non ETH tokens
                if (symbol !== "ETH") {
                  return
                }

                const asset = faucetAssets.find((asset) => asset.symbol === symbol)
                console.log("asset in deployAndFaucet: ", asset)
                if (asset) {
                  const token = {
                    address: address,
                    name: asset.name,
                    symbol: asset.symbol,
                    decimals: asset.decimals,
                  }
                  const txResult = await this.getFaucet(
                    currentAccount,
                    token,
                    asset.amount,
                    true,
                    testAcc,
                  )
                  if (txResult && txResult.txHash) {
                    lastTxHash = txResult.txHash
                  }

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
                }
              },
            )

            await Promise.all(tokenPromises)
          }
        } else {
          // Deploy tokens
          const deployPromises = faucetAssets.map(async (asset) => {
            let token = {
              address: AztecAddress.ZERO.toString(),
              name: asset.name,
              symbol: asset.symbol,
              decimals: asset.decimals,
            }

            const address = await this.tokenService.deployToken(testAcc, token)
            token.address = address.toString()

            const txResult = await this.getFaucet(
              currentAccount,
              token,
              asset.amount,
              false,
              testAcc,
            )
            if (txResult && txResult.txHash) {
              lastTxHash = txResult.txHash
            }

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
          })

          await Promise.all(deployPromises)
        }
      } else {
        const faucetPromises = tokens.map(async (token, i) => {
          console.log("token in deployAndFaucet: ", token)
          const asset = i < faucetAssets.length ? faucetAssets[i] : faucetAssets[0]
          const amount = asset.amount ? asset.amount : "1000"
          const txResult = await this.getFaucet(currentAccount, token, amount, true, testAcc)
          if (txResult && txResult.txHash) {
            lastTxHash = txResult.txHash
          }

          // Add to list of received tokens
          receivedTokens.push({
            address: token.address,
            name: token.name,
            symbol: token.symbol,
            decimals: token.decimals,
            logo: getLogoForSymbol(token.symbol),
            amount: parseFloat(amount),
            price: getPriceForSymbol(token.symbol),
          })
        })

        await Promise.all(faucetPromises)
      }

      return {
        success: true,
        tokens: receivedTokens,
        txHash: lastTxHash,
      }
    } catch (error) {
      console.error("Error in deployAndFaucet:", error)
      return {
        success: false,
        tokens: [],
        error: error instanceof Error ? error.message : "Unknown error getting faucet tokens",
      }
    }
  }

  public async getFaucet(
    account: AccountState,
    token: Token,
    amount: string,
    skipMint: boolean,
    wallet: AccountWallet,
  ): Promise<{ txHash?: string }> {
    const accAddress = await compAddrToAztecAddr(account.completeAddress)

    if (!skipMint) {
      await Promise.all([
        this.tokenService.mintToken(token, amount, true, wallet),
        this.tokenService.mintToken(token, amount, false, wallet),
      ])
    }

    // Run both token transfers concurrently
    const getTokenPromises = []

    // temp measure to skip public token transfers on devnet
    if (!NetworkStorage.isProd()) {
      getTokenPromises.push(this.tokenService.sendToken(token, accAddress, amount, true, wallet))
    }

    // This will be the transaction we capture for history
    const privateTransferPromise = this.tokenService.sendToken(
      token,
      accAddress,
      amount,
      false,
      wallet,
    )
    getTokenPromises.push(privateTransferPromise)

    const results = await Promise.all(getTokenPromises)

    // Get the last transaction result (should be the private transfer)
    const lastTxResult = results[results.length - 1]
    const txHash = lastTxResult ? await lastTxResult.txHash : undefined

    // Just add the token globally, no longer to the account specifically
    TokenStorage.addToken(token)

    return {
      txHash,
    }
  }
}

const getFaucetAssets = () => {
  const networkType = NetworkStorage.getNetworkSync().type
  if (networkType === NETWORK.TESTNET) {
    return [faucetAssets[0]]
  } else {
    return [faucetAssets[0]]
  }
}

const faucetAssets = [
  {
    name: "Ethereum",
    symbol: "ETH",
    decimals: 18,
    amount: "3",
  },
  {
    name: "Dai Stablecoin",
    symbol: "DAI",
    decimals: 18,
    amount: "1000",
  },
  {
    name: "USD Coin",
    symbol: "USDC",
    decimals: 6,
    amount: "1000",
  },
]

export const ASSET_CONSTANTS = {
  ETH: {
    price: 2851.77,
    change: 1.34,
    changeAmount: 164.64,
    logo: ethLogo,
  },
  DAI: {
    price: 1.0,
    change: 0.02,
    changeAmount: 0.12,
    logo: daiLogo,
  },
  USDC: {
    price: 1.0,
    change: 0.02,
    changeAmount: 0.12,
    logo: usdcLogo,
  },
  ANY: {
    price: 1.0,
    change: 0.1,
    changeAmount: 5,
    logo: unknownLogo,
  },
}

// Helper function to get logo for a token symbol
function getLogoForSymbol(symbol: string): string {
  if (symbol === "ETH") return ethLogo
  if (symbol === "DAI") return daiLogo
  if (symbol === "USDC") return usdcLogo
  return unknownLogo
}

// Helper function to get price for a token symbol
function getPriceForSymbol(symbol: string): number {
  if (symbol === "ETH") return ASSET_CONSTANTS.ETH.price
  if (symbol === "DAI") return ASSET_CONSTANTS.DAI.price
  if (symbol === "USDC") return ASSET_CONSTANTS.USDC.price
  return ASSET_CONSTANTS.ANY.price
}
