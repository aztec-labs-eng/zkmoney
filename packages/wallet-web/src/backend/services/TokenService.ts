import { AccountWallet, Fr, AztecAddress, Contract, PXE, type AztecNode } from "@aztec/aztec.js"
import { formatUnits, parseUnits } from "viem"
import { compAddrToAztecAddr, getObsidionDeployer, getPaymentOptions } from "src/utils"
import { Balances, Token } from "src/types"
import { assert } from "ts-essentials"
import { AccountStorage, BalanceStorage, NetworkStorage } from "./storages"
import { TokenContract } from "@aztec/noir-contracts.js/Token"
import { TESTNET_TIMEOUT } from "@obsidion/kernel"

export const TOKENS_LOCAL_STORAGE_KEY = "obsidion_tokens"

interface NetworkTokenData {
  [network: string]: [string, Token][] // Array of [address, Token] pairs
}

export class TokenService {
  private isLoadingBalances = false

  constructor(
    public pxe: PXE,
    private node: AztecNode,
    private currentWallet: AccountWallet,
    private timeout?: number,
  ) {
    this.pxe = pxe
    this.node = node
    this.currentWallet = currentWallet
    this.timeout = timeout
  }

  private loadTokensFromLocalStorage(): Map<string, Token> {
    try {
      const network = NetworkStorage.getNetworkSync().name
      const allTokens = this.getAllNetworkTokens()
      const networkTokens = allTokens[network] || []
      return new Map(networkTokens)
    } catch (error) {
      console.error("Error loading tokens from localStorage:", error)
      return new Map<string, Token>()
    }
  }

  private saveTokensToLocalStorage(tokens: Map<string, Token>) {
    const network = NetworkStorage.getNetworkSync().name
    const allTokens = this.getAllNetworkTokens()

    if (tokens) {
      // Ensure no duplicate tokens
      const uniqueTokens = Array.from(tokens.values())

      if (uniqueTokens.length !== tokens.size) {
        tokens = new Map(uniqueTokens.map((token) => [token.address, token]))
      }

      const tokensArray = Array.from(tokens.entries())
      allTokens[network] = tokensArray
      localStorage.setItem(TOKENS_LOCAL_STORAGE_KEY, JSON.stringify(allTokens))
    } else {
      delete allTokens[network]
      if (Object.keys(allTokens).length === 0) {
        localStorage.removeItem(TOKENS_LOCAL_STORAGE_KEY)
      } else {
        localStorage.setItem(TOKENS_LOCAL_STORAGE_KEY, JSON.stringify(allTokens))
      }
    }
  }

  private getAllNetworkTokens(): NetworkTokenData {
    try {
      const stored = localStorage.getItem(TOKENS_LOCAL_STORAGE_KEY)
      return stored ? JSON.parse(stored) : {}
    } catch (error) {
      console.error("Error loading tokens from localStorage:", error)
      return {}
    }
  }

  public async addTokenToAccount(token: Token) {
    console.log("[tokenService.addTokenToAccount]...")

    // Contract validity check
    try {
      await this.getTokenContract(AztecAddress.fromString(token.address), this.currentWallet)
    } catch (error) {
      console.error("Error adding token to account:", error)
      throw error
    }

    await AccountStorage.addToken(token.address)
    this.addToken(token)
  }

  public async removeTokenFromAccount(tokenAddress: string): Promise<void> {
    console.log("[tokenService.removeTokenFromAccount]...")
    await AccountStorage.removeToken(tokenAddress.toLowerCase())
    this.removeToken(tokenAddress)
  }

  public getCurrentAccountTokens(): Token[] {
    const accountTokens = AccountStorage.getTokens()
    const tokens = this.getTokens()
    const currentAccountTokens = tokens.filter((token) => accountTokens.includes(token.address))

    return currentAccountTokens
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

      const balances = await this.getBalances(
        address,
        currentAccount.tokens,
        signal,
        this.currentWallet,
      )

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

  public async getAccountBalancesFromLocalStorage() {
    console.log("[tokenService.getBalancesFromLocalStorage]...")
    const currentAccount = AccountStorage.getCurrentAccount()
    assert(currentAccount, "No account selected")
    const balances: Balances = {}

    currentAccount.tokens.forEach((token) => {
      const balance = BalanceStorage.getBalance(currentAccount.completeAddress, token)
      if (balance) {
        balances[token] = balance
      }
    })

    console.log("[tokenService.getBalancesFromLocalStorage] balances: ", balances)

    return balances
  }

  public addToken(token: Token) {
    const tokens = this.loadTokensFromLocalStorage() ?? new Map<string, Token>()
    assert(token.name, "Token name is required")
    assert(token.symbol, "Token symbol is required")
    assert(token.decimals, "Token decimals are required")
    assert(token.address, "Token address is required")

    const existingTokenIndex = tokens.has(token.address)
    if (!existingTokenIndex) {
      tokens.set(token.address, token)
    } else {
      // Update the existing token if needed
      tokens.set(token.address, token)
    }
    this.saveTokensToLocalStorage(tokens)
  }

  public removeToken(tokenAddress: string) {
    const tokens = this.loadTokensFromLocalStorage()
    assert(tokens, "No tokens found")
    tokens.delete(tokenAddress)
    this.saveTokensToLocalStorage(tokens)
  }

  public async deployToken(wallet: AccountWallet, token: Token): Promise<AztecAddress> {
    console.log(
      "[tokenService.deployToken]...",
      "wallet: ",
      wallet.getAddress().toString(),
      "token: ",
      token.name,
    )
    const TokenContract = (await import("@aztec/noir-contracts.js/Token")).TokenContract
    const options = await getPaymentOptions(this.pxe, true)

    try {
      const deploy = await TokenContract.deploy(
        wallet,
        wallet.getAddress(),
        token.name,
        token.symbol,
        token.decimals,
      )
        .send({
          contractAddressSalt: Fr.random(),
          universalDeploy: true,
          ...options,
        })
        .wait({
          timeout: this.timeout,
        })

      token.address = deploy.contract.address.toString()
      this.addToken(token)

      return deploy.contract.address
    } catch (error) {
      console.error("Error deploying contract:", error)
      throw error
    }
  }

  public async getBalances(
    userAddress: AztecAddress,
    tokenAddresses: string[],
    signal: AbortSignal,
    wallet: AccountWallet,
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
    const tokens = this.loadTokensFromLocalStorage()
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
        const tokenContract = await this.getTokenContract(
          AztecAddress.fromString(token.address),
          wallet,
        )

        // Fetch private and public balances concurrently
        const [privateBalanceResult, publicBalanceResult] = await Promise.all([
          // Private balance
          (async () => {
            if (signal.aborted) {
              throw new Error("Operation aborted")
            }

            try {
              const rawPrivateBalance = await tokenContract
                .withWallet(wallet)
                .methods.balance_of_private(userAddress)
                .simulate()
              console.log("[tokenService.getBalances] rawPrivateBalance: ", rawPrivateBalance)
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

            // temp measure to skip public token balance fetching on devnet
            try {
              const testAccount = await getObsidionDeployer(this.pxe)
              const rawPublicBalance = await tokenContract
                .withWallet(testAccount)
                .methods.balance_of_public(userAddress)
                .simulate()
              console.log("[tokenService.getBalances] rawPublicBalance: ", rawPublicBalance)
              return Number(formatUnits(rawPublicBalance, token.decimals))
            } catch (error) {
              console.error(`Error fetching public balance for token ${token.address}:`, error)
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

  async mintToken(token: Token, amount: string, isPublic: boolean, wallet: AccountWallet) {
    assert(wallet, "No wallet available. Please create an account first.")

    console.log(
      "[tokenService.mintToken]...",
      "wallet: ",
      wallet.getAddress().toString(),
      "token: ",
      token,
      "amount: ",
      amount,
      "isPublic: ",
      isPublic,
    )

    try {
      const contract = await this.getTokenContract(AztecAddress.fromString(token.address), wallet)
      const mintAmount = this.parseAmount(amount, token.address, token.decimals)

      const options = await getPaymentOptions(this.pxe, true)

      let mintTx
      if (isPublic) {
        mintTx = contract.methods.mint_to_public(wallet.getAddress(), mintAmount).send(options)
      } else {
        mintTx = contract.methods
          .mint_to_private(wallet.getAddress(), wallet.getAddress(), mintAmount)
          .send(options)
      }

      await mintTx.wait({
        timeout: this.timeout,
      })
      console.log(`Minted ${amount} tokens for contract at ${token.address}`)
    } catch (error) {
      console.error("Error minting tokens:", error)
      throw error
    }
  }

  public async sendToken(
    token: Token,
    recipient: AztecAddress,
    amount: string,
    isPublic: boolean,
    sender?: AccountWallet,
  ) {
    const wallet = sender ?? this.currentWallet
    assert(wallet, "No sender wallet available. Please create an account first.")

    await this.pxe.registerSender(wallet.getAddress())

    try {
      const tokenContract = await this.getTokenContract(
        AztecAddress.fromString(token.address),
        wallet,
      )
      const sendAmount = this.parseAmount(amount, token.address, token.decimals)
      const options = await getPaymentOptions(this.pxe, sender !== undefined)

      // TODO: save pending tx with tx service
      let sendTx
      if (isPublic) {
        console.log(
          "send public:",
          wallet.getAddress().toString(),
          "tokenAddress: ",
          token.address,
          "recipient: ",
          recipient.toString(),
          "sendAmount: ",
          sendAmount,
        )

        sendTx = tokenContract.methods
          .transfer_in_public(wallet.getAddress(), recipient, sendAmount, 0)
          .send(options)
      } else {
        console.log(
          "send private:",
          wallet.getAddress().toString(),
          "token: ",
          token,
          "recipient: ",
          recipient.toString(),
          "sendAmount: ",
          sendAmount,
        )

        // sendTx = tokenContract.methods.transfer(recipient, sendAmount).send(options)
        sendTx = tokenContract.methods
          .transfer_in_private(wallet.getAddress(), recipient, sendAmount, 0)
          .send(options)
      }

      return await sendTx.wait({
        timeout: this.timeout,
      })

      // TODO: update the tx with tx service
    } catch (error) {
      console.error("Error sending tokens:", error)
      throw error
    }
  }

  public async shieldToken(
    token: Token,
    recipient: AztecAddress,
    amount: string,
    sender?: AccountWallet,
  ) {
    const wallet = sender ?? this.currentWallet
    assert(wallet, "No wallet set. Please call setupTokens first.")

    console.log(
      "[tokenService.send_to_private]...",
      "wallet: ",
      wallet.getAddress().toString(),
      "token: ",
      token,
      "recipient: ",
      recipient.toString(),
      "amount: ",
      amount,
    )

    const tokenContract = await this.getTokenContract(
      AztecAddress.fromString(token.address),
      wallet,
    )
    const options = await getPaymentOptions(this.pxe, sender !== undefined)

    // Convert the amount to a number, multiply by 1e9, then convert to BigInt
    const shieldAmount = this.parseAmount(amount, token.address, token.decimals)

    try {
      const shieldTx = tokenContract.methods
        .transfer_to_private(recipient, shieldAmount)
        .send(options)

      // TODO: save pending tx with tx service
      return await shieldTx.wait({
        timeout: this.timeout,
      })
    } catch (error) {
      console.error("Error shielding tokens:", error)
      throw error
    }
  }

  public async unshieldToken(
    token: Token,
    recipient: AztecAddress,
    amount: string,
    sender?: AccountWallet,
  ) {
    const wallet = sender ?? this.currentWallet
    assert(wallet, "No wallet set. Please call setupTokens first.")

    console.log(
      "[tokenService.send_to_public]...",
      "wallet: ",
      wallet.getAddress().toString(),
      "token: ",
      token,
      "recipient: ",
      recipient.toString(),
      "amount: ",
      amount,
    )

    try {
      const tokenContract = await this.getTokenContract(
        AztecAddress.fromString(token.address),
        wallet,
      )
      const unshieldAmount = this.parseAmount(amount, token.address, token.decimals)
      const options = await getPaymentOptions(this.pxe, sender !== undefined)

      // Perform the unshield transaction
      const unshieldTx = tokenContract.methods
        .transfer_to_public(wallet.getAddress(), recipient, unshieldAmount, 0)
        .send(options)

      // TODO: save pending tx with tx service
      return await unshieldTx.wait({
        timeout: this.timeout,
      })
      // TODO: update tx with tx service
    } catch (error) {
      console.error("Error unshielding tokens:", error)
      throw error
    }
  }

  public getTokens(): Token[] {
    const tokens = this.loadTokensFromLocalStorage()
    assert(tokens, "No tokens found")
    return Array.from(tokens.values())
  }

  public parseAmount(amount: string, address: string, decimals: number): bigint {
    if (decimals === 0) {
      return BigInt(amount)
    }
    return parseUnits(amount.toString(), decimals)
  }

  private async importTokenContract(address: AztecAddress) {
    let tokenContractMetadata = await this.pxe.getContractMetadata(address)
    const instanceNotFound = !tokenContractMetadata.contractInstance
    if (instanceNotFound) {
      tokenContractMetadata.contractInstance = await this.node.getContract(address)
    }

    if (!tokenContractMetadata.contractInstance) {
      throw new Error("Token contract not found")
    }

    const tokenContractClass = await this.pxe.getContractClassMetadata(
      tokenContractMetadata.contractInstance.originalContractClassId,
      true,
    )
    if (!tokenContractClass.artifact) {
      // TODO: How to support multiple types of token contracts?
      tokenContractClass.artifact = TokenContract.artifact
    }

    if (instanceNotFound) {
      await this.pxe.registerContract({
        instance: tokenContractMetadata.contractInstance,
        artifact: tokenContractClass.artifact,
      })
    }

    return {
      instance: tokenContractMetadata.contractInstance,
      artifact: tokenContractClass.artifact,
    }
  }

  private async getTokenContract(address: AztecAddress, wallet: AccountWallet) {
    const { instance, artifact } = await this.importTokenContract(address)
    return await Contract.at(instance.address, artifact, wallet)
  }
}
