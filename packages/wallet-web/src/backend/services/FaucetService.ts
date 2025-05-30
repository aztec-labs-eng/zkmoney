import { AccountWallet, AztecAddress } from "@aztec/aztec.js"
import { assert } from "ts-essentials"
import { AccountStorage, NetworkStorage, TokenStorage, ASSET_CONSTANTS } from "../index"
import { AccountState, Token, TokenInTxService } from "src/types"
import { ContractService, DEFAULT_DECIMALS, TokenService, USDC_DECIMALS } from "@obsidion/kernel"

// Define a type for the result of faucet operations
export type FaucetResult = {
  success: boolean
  tokens: TokenInTxService[]
  txHash?: string
  error?: string
}

export class FaucetService {
  private tokenService: TokenService
  private obsidionDeployer: AccountWallet

  constructor(tokenService: TokenService, obsidionDeployer: AccountWallet) {
    this.tokenService = tokenService
    this.obsidionDeployer = obsidionDeployer
  }

  public async deployAndFaucet(): Promise<FaucetResult> {
    console.log("deployAndFaucet...")

    if (!this.obsidionDeployer) {
      console.error("Obsidion deployer not found")
      return {
        success: false,
        tokens: [],
        error: "Obsidion deployer not found",
      }
    }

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

      const receivedTokens: TokenInTxService[] = []

      // Store the last transaction hash for the faucet operations
      let lastTxHash: string | undefined

      if (tokens.length === 0) {
        if (NetworkStorage.isProd()) {
          // Fetch the address from the server
          const fetchedTokenAddresses = {
            ETH: await ContractService.getInstance().getContractAddress("ETH"),
            DAI: await ContractService.getInstance().getContractAddress("DAI"),
            USDC: await ContractService.getInstance().getContractAddress("USDC"),
          }
          console.log("fetchedTokenAddresses in deployAndFaucet: ", fetchedTokenAddresses)
          if (fetchedTokenAddresses) {
            const tokenPromises = Object.entries(fetchedTokenAddresses).map(
              async ([symbol, address]) => {
                console.log("symbol in deployAndFaucet: ", symbol, "address: ", address)
                // temp measure to skip non USDC tokens
                // if (symbol !== "USDC") {
                //   return
                // }
                // Only process tokens that have valid addresses (non-empty)
                // if (!address || address.trim() === "") {
                //   return
                // }

                const asset = faucetAssets.find((asset) => {
                  console.log("asset.symbol: ", asset.symbol)
                  console.log("symbol: ", symbol)
                  return asset.symbol === symbol
                })
                console.log("asset in deployAndFaucet: ", asset)
                if (asset) {
                  const token = {
                    address: address?.toString() ?? "",
                    name: asset.name,
                    symbol: asset.symbol,
                    decimals: asset.decimals,
                  }
                  const txResult = await this.getFaucet(
                    currentAccount,
                    token,
                    asset.amount,
                    this.obsidionDeployer,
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

            const address = await this.tokenService.deployToken(
              this.obsidionDeployer,
              token.name,
              token.symbol,
              Number(asset.amount),
            )

            TokenStorage.addToken(token)

            token.address = address.toString()

            const txResult = await this.getFaucet(
              currentAccount,
              token,
              asset.amount,
              this.obsidionDeployer,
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
          const txResult = await this.getFaucet(
            currentAccount,
            token,
            amount,
            this.obsidionDeployer,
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
    wallet: AccountWallet,
  ): Promise<{ txHash?: string }> {
    // patch: minting nemi's token instead of anything else
    // some ppl still have the old USDC address in their local storage
    // if (
    //   NetworkStorage.isProd() &&
    //   token.symbol === "USDC" &&
    //   token.address !== "0x07611aaf9ff6f0c8195b1bcd22f769b942ab5b3bc746ab05acfc36e817241c8b"
    // ) {
    //   token.address = "0x07611aaf9ff6f0c8195b1bcd22f769b942ab5b3bc746ab05acfc36e817241c8b"
    // }
    //import the token
    // await this.tokenService.importTokenContract(AztecAddress.fromString(token.address))

    const result = await this.tokenService.dripToken(token, amount, false)
    const txHash = (await result.txPromise).txHash

    // Just add the token globally, no longer to the account specifically
    TokenStorage.addToken(token)

    return {
      txHash,
    }
  }
}

const getFaucetAssets = () => {
  // Always use USDC regardless of network type
  return [faucetAssets[2]] // USDC is at index 2
  // return [faucetAssets[0]] // USDC is at index 2
}

const faucetAssets = [
  {
    name: "Ethereum",
    symbol: "ETH",
    decimals: DEFAULT_DECIMALS,
    amount: "3",
  },
  {
    name: "Dai Stablecoin",
    symbol: "DAI",
    decimals: DEFAULT_DECIMALS,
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
function getLogoForSymbol(symbol: string): string {
  if (symbol === "ETH") return ASSET_CONSTANTS.ETH.logo
  if (symbol === "DAI") return ASSET_CONSTANTS.DAI.logo
  if (symbol === "USDC") return ASSET_CONSTANTS.USDC.logo
  return ASSET_CONSTANTS.ANY.logo
}

// Helper function to get price for a token symbol
function getPriceForSymbol(symbol: string): number {
  if (symbol === "ETH") return ASSET_CONSTANTS.ETH.price
  if (symbol === "DAI") return ASSET_CONSTANTS.DAI.price
  if (symbol === "USDC") return ASSET_CONSTANTS.USDC.price
  return ASSET_CONSTANTS.ANY.price
}
