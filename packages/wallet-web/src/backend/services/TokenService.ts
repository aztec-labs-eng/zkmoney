import { AccountWallet, Fr, AztecAddress, Contract, PXE, type AztecNode } from "@aztec/aztec.js"
import { formatUnits, parseUnits } from "viem"
import { compAddrToAztecAddr, getEmailRegistryURL } from "src/utils"
import { Balances, Token } from "src/types"
import { assert } from "ts-essentials"
import { AccountStorage, BalanceStorage, TokenStorage } from "../storages"
import {
  TokenTransactionService,
  TokenTransactionResult,
  KernelAccountWalletWithKey,
  RETRY_TRANSACTION_WAIT_OPTIONS,
  simulatePublicCall,
  TESTNET_TIMEOUT,
  getPaymentOptions,
} from "@obsidion/kernel"
import { EventEmitter } from "eventemitter3"
import { ASSET_CONSTANTS } from "./AssetConstants"

export class TokenService extends EventEmitter {
  private isLoadingBalances = false
  private tokenTransactionService: TokenTransactionService

  constructor(
    public pxe: PXE,
    public node: AztecNode,
    private currentWallet: KernelAccountWalletWithKey,
    private timeout?: number,
  ) {
    super()
    this.pxe = pxe
    this.node = node
    this.currentWallet = currentWallet
    this.timeout = timeout || TESTNET_TIMEOUT

    //hardcoding usdc for now. I should not do this.

    this.tokenTransactionService = new TokenTransactionService(pxe, node, currentWallet, "USDC")
  }

  public async getAccountBalances(signal: AbortSignal) {
    console.log("[tokenService.getAccountBalances]...")

    if (this.isLoadingBalances) {
      console.log("[tokenService.getAccountBalances] Skipping, already fetching balances")
      return
    }

    try {
      this.isLoadingBalances = true
      console.log("[tokenService.getAccountBalances]...")
      const currentAccount = AccountStorage.getCurrentAccount()
      assert(currentAccount, "No account selected")

      const address = await compAddrToAztecAddr(currentAccount.completeAddress)
      assert(
        address.equals(this.currentWallet.getAddress()),
        "Current account address does not match",
      )

      // Get all tokens instead of account tokens
      const allTokens = TokenStorage.getTokens()
      const tokenAddresses = allTokens.map((token) => token.address)

      const balances = await this.getBalances(address, tokenAddresses, signal, this.currentWallet)

      if (!balances) {
        console.log("No balances found in getAccountBalances")
        return
      }

      for (const [token, balance] of Object.entries(balances)) {
        BalanceStorage.updateBalance(currentAccount.completeAddress, token, balance)
      }

      console.log("[tokenService.getAccountBalances] balances: ", balances)

      return balances
    } finally {
      // Reset flag when done, whether successful or not
      this.isLoadingBalances = false
    }
  }

  public async getTokenPrice(symbol: string[] = ["eth"]) {
    return this.tokenTransactionService.getTokenPrice(symbol[0])
  }

  public async fetchTokenInformation(address: string) {
    const tokenAddress = AztecAddress.fromString(address)
    return this.tokenTransactionService.fetchTokenInformation(tokenAddress)
  }

  public async getAccountBalancesFromLocalStorage() {
    console.log("[tokenService.getBalancesFromLocalStorage]...")
    const currentAccount = AccountStorage.getCurrentAccount()
    assert(currentAccount, "No account selected")
    const balances: Balances = {}

    // Get all tokens instead of account tokens
    const allTokens = TokenStorage.getTokens()

    // Check balances for all tokens
    allTokens.forEach((token) => {
      const balance = BalanceStorage.getBalance(currentAccount.completeAddress, token.address)
      if (balance) {
        balances[token.address] = balance
      }
    })

    console.log("[tokenService.getBalancesFromLocalStorage] balances: ", balances)

    return balances
  }

  public async deployToken(wallet: AccountWallet, token: Token): Promise<AztecAddress> {
    console.log(
      "[tokenService.deployToken]...",
      "wallet: ",
      wallet.getAddress().toString(),
      "token: ",
      token.name,
    )
    const options = await getPaymentOptions(true)

    try {
      const deployedAddress = await this.tokenTransactionService.deployToken(
        wallet,
        token.name,
        token.symbol,
        token.decimals,
        options,
      )

      token.address = deployedAddress.toString()
      TokenStorage.addToken(token)

      return deployedAddress
    } catch (error) {
      console.error("Error deploying contract:", error)
      throw error
    }
  }

  public async getBalances(
    userAddress: AztecAddress,
    tokenAddresses: string[],
    signal: AbortSignal,
    wallet: KernelAccountWalletWithKey,
  ): Promise<Balances | undefined> {
    console.log(
      "[tokenService.getBalances]...",
      "userAddress: ",
      userAddress.toString(),
      "tokenAddresses: ",
      tokenAddresses,
      "wallet: ",
      wallet?.getAddress().toString(),
    )
    assert(this.pxe, "No pxe set. Please call setupTokens first.")

    const balances: Balances = {}
    const tokens = TokenStorage.loadTokensFromLocalStorage()
    assert(tokens, "No tokens found")

    // Filter valid token addresses
    const validTokenAddresses = tokenAddresses.filter((address) => address && tokens.has(address))

    try {
      // Create an array of promises for all token balance fetches
      const balancePromises = validTokenAddresses.map(async (address) => {
        // Check if operation was aborted
        if (signal.aborted) {
          throw new Error("Operation aborted")
        }

        const token = tokens.get(address)!
        const tokenAddress = AztecAddress.fromString(token.address)

        // Fetch private and public balances concurrently
        const [privateBalanceResult, publicBalanceResult] = await Promise.all([
          // Private balance
          (async () => {
            if (signal.aborted) {
              throw new Error("Operation aborted")
            }

            try {
              const rawPrivateBalance = await this.tokenTransactionService.getPrivateBalance(
                tokenAddress,
                userAddress,
              )
              console.log("rawPrivateBalance: ", rawPrivateBalance)
              return Number(formatUnits(rawPrivateBalance, token.decimals))
            } catch (error) {
              console.error(`Error fetching private balance for token ${token.address}:`, error)
              return 0
            }
          })(),

          // Public balance
          (async () => {
            if (signal.aborted) {
              throw new Error("Operation aborted")
            }

            try {
              const rawPublicBalance = await this.tokenTransactionService.getPublicBalance(
                tokenAddress,
                userAddress,
              )
              console.log("rawPublicBalance: ", rawPublicBalance)
              return Number(formatUnits(rawPublicBalance, token.decimals))
            } catch (error) {
              console.log(`Error fetching public balance for token ${token.address}:`, error)
              return 0
            }
          })(),
        ])

        return {
          address: token.address,
          balances: {
            privateBalance: privateBalanceResult,
            publicBalance: publicBalanceResult,
          },
        }
      })

      // Wait for all balance fetches to complete
      const results = await Promise.all(balancePromises)

      // Populate the balances object
      results.forEach((result) => {
        balances[result.address] = result.balances
      })

      // Add zero balances for invalid addresses
      tokenAddresses.forEach((address) => {
        if (!address || !tokens.has(address)) {
          balances[address] = { privateBalance: 0, publicBalance: 0 }
        }
      })

      return balances
    } catch (error) {
      if (signal.aborted) {
        console.log("Asset loading aborted in getBalances, TokenService")
        return undefined
      }
      console.error("Error fetching balances:", error)
      throw error
    }
  }

  async dripToken(
    token: Token,
    amount: string,
    isPublic: boolean,
  ): Promise<TokenTransactionResult> {
    if (amount === "0") {
      throw new Error("Drip amount cannot be zero")
    }

    console.log(
      "[tokenService.dripToken]...",
      "token: ",
      token,
      "amount: ",
      amount,
      "recipient: ",
      this.currentWallet.getAddress().toString(),
      "isPublic: ",
      isPublic,
    )

    return await this.tokenTransactionService.dripToken(
      AztecAddress.fromString(token.address),
      amount,
      isPublic,
    )
  }

  async mintToken(
    token: Token,
    amount: string,
    recipient: AztecAddress,
    isPublic: boolean,
    wallet: AccountWallet,
  ): Promise<TokenTransactionResult> {
    if (amount === "0") {
      throw new Error("Mint amount cannot be zero")
    }

    assert(wallet, "No wallet available.")

    console.log(
      "[tokenService.mintToken]...",
      "wallet: ",
      wallet.getAddress().toString(),
      "token: ",
      token,
      "amount: ",
      amount,
      "recipient: ",
      recipient.toString(),
      "isPublic: ",
      isPublic,
    )

    this.emit("status", "initializing", 10)

    try {
      const tokenAddress = AztecAddress.fromString(token.address)
      const options = await getPaymentOptions(true)

      if (isPublic) {
        return this.tokenTransactionService.mintTokensPublic(
          wallet,
          tokenAddress,
          amount,
          recipient,
          options,
        )
      } else {
        return this.tokenTransactionService.mintTokensPrivate(
          wallet,
          tokenAddress,
          amount,
          recipient,
          options,
        )
      }
    } catch (error) {
      console.error("Error minting tokens:", error)
      this.emit("status", "failed", 100, undefined)
      throw error
    }
  }

  public async sendToken(
    token: Token,
    recipient: AztecAddress,
    amount: string,
    sourceView: "public" | "private",
    destinationView: "public" | "private",
    sender?: AccountWallet,
  ): Promise<TokenTransactionResult> {
    if (amount === "0") {
      throw new Error("Send amount cannot be zero")
    }
    console.log("amount: ", amount)

    const wallet = sender ?? this.currentWallet
    assert(wallet, "No sender wallet available. Please create an account first.")

    // await this.pxe.registerSender(wallet.getAddress())

    this.emit("status", "initializing", 10)

    try {
      const tokenAddress = AztecAddress.fromString(token.address)
      const options = await getPaymentOptions(sender !== undefined)

      return this.tokenTransactionService.sendToken(
        wallet,
        tokenAddress,
        recipient,
        amount,
        sourceView,
        destinationView,
        options,
      )
    } catch (error) {
      console.error("Error sending tokens:", error)
      this.emit("status", "failed", 100, undefined)
      throw error
    }
  }

  // public async parseAmount(amount: string, address: string, decimals: number): Promise<bigint> {
  //   return this.tokenTransactionService.parseAmount(
  //     amount,
  //     AztecAddress.fromString(address),
  //     decimals,
  //   )
  // }

  // public async importTokenContract(address: AztecAddress) {
  //   return this.tokenTransactionService.importTokenContract(address)
  // }

  // private async getTokenContract(address: AztecAddress, wallet: AccountWallet) {
  //   const { instance, artifact } = await this.importTokenContract(address)
  //   return await Contract.at(instance.address, artifact, wallet)
  // }

  public async updateAssetPrices() {
    try {
      const priceData = await this.getTokenPrice()

      if (!priceData) return false

      // Check which data format we received
      let ethData = null

      if (priceData.ethereum) {
        // Direct API response or email registry response
        ethData = priceData.ethereum
      } else if (priceData.eth) {
        // Alternate format
        ethData = priceData.eth
      }

      if (ethData && ethData.usd) {
        ASSET_CONSTANTS.ETH.price = ethData.usd
        ASSET_CONSTANTS.ETH.change = parseFloat((ethData.usd_24h_change || 0).toFixed(2))
        ASSET_CONSTANTS.ETH.changeAmount = parseFloat(
          ((ethData.usd * (ethData.usd_24h_change || 0)) / 100).toFixed(2),
        )
      }

      // Keep DAI and USDC at 1.0 USD
      ASSET_CONSTANTS.DAI.price = 1.0
      ASSET_CONSTANTS.USDC.price = 1.0

      console.log("Updated asset prices:", {
        ETH: ASSET_CONSTANTS.ETH.price,
        DAI: ASSET_CONSTANTS.DAI.price,
        USDC: ASSET_CONSTANTS.USDC.price,
      })

      return true
    } catch (error) {
      console.error("Error updating asset prices:", error)
      return false
    }
  }
}
