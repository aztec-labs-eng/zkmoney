import { AccountWallet, Fr, AztecAddress, Contract, PXE, type AztecNode, readFieldCompressedString } from "@aztec/aztec.js"
import { formatUnits, parseUnits } from "viem"
import { compAddrToAztecAddr, getEmailRegistryURL, getPaymentOptions } from "src/utils"
import { Balances, Token } from "src/types"
import { assert } from "ts-essentials"
import { AccountStorage, AddressStorage, BalanceStorage } from "./storages"
import { KernelAccountWalletWithKey, RETRY_TRANSACTION_WAIT_OPTIONS, simulatePublicCall } from "@obsidion/kernel"
import { TokenStorage } from "./storages/TokenStorage"
import { EventEmitter } from "eventemitter3"
import { createAsyncTransaction, TokenTransactionResult, TESTNET_TIMEOUT } from "@obsidion/kernel"
import { ASSET_CONSTANTS } from "./AssetConstants"
import { TokenContractArtifact, TokenContract } from "@defi-wonderland/aztec-standards/current/artifacts/artifacts/Token"
import { DripperContractArtifact, DripperContract } from "@defi-wonderland/aztec-standards/current/artifacts/artifacts/Dripper"


const AZTEC_TOKEN_CLASS_ID = "0x07cec63fc8993153bfd64b5a9005af4e80414788c5d25763474db5f516f97d06"
const NEMI_TOKEN_CLASS_ID = "0x22553ab26deb9bf9dfaaf6d976c13122324ed2ee475813f9759a9624f33a5dd6"
const SIMPLE_TOKEN_CLASS_ID = "0x24ebbf58b999aad0b15a44b1f0f0cb394bf3e3e2fcdd27cdd3debd1f5ebfb2ea"
const DEFI_WONDERLAND_TOKEN_CLASS_ID = "0x1d7e0214484f375fd04f15478f20c9274d7ac7d9c3e6ce4efa690743e31cf258"

//hopefully can get rid of this soon
export const getSupportedTokenClasses = async () => {
  return {
    AZTEC_TOKEN: {
      CLASS_ID: AZTEC_TOKEN_CLASS_ID,
      ARTIFACT: (await import("@aztec/noir-contracts.js/Token")).TokenContractArtifact,
    },
    NEMI_TOKEN: {
      CLASS_ID: NEMI_TOKEN_CLASS_ID,
      ARTIFACT: (await import("@obsidion/kernel")).TokenContractArtifact,
    },
    SIMPLE_TOKEN: {
      CLASS_ID: SIMPLE_TOKEN_CLASS_ID,
      ARTIFACT: (await import("@aztec/noir-contracts.js/SimpleToken")).SimpleTokenContractArtifact,
    },
    DEFI_WONDERLAND_TOKEN: {
      CLASS_ID: DEFI_WONDERLAND_TOKEN_CLASS_ID,
      ARTIFACT: TokenContractArtifact,
    },
  }
}

export class TokenService extends EventEmitter {
  private isLoadingBalances = false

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
    try {
      // First try to get from the email registry server
      try {
        const response = await fetch(`${getEmailRegistryURL()}/api/prices/prices`)

        if (response.ok) {
          const data = await response.json()
          console.log("Price data from server:", data)

          // The response should be { lastUpdated: number, prices: { ethereum: { usd: number, usd_24h_change: number } } }
          if (data && data.prices) {
            return data.prices
          }
        } else {
          console.log(`Server responded with status: ${response.status}`)
        }
        console.log("Could not fetch from email registry, falling back to CoinGecko")
      } catch (error) {
        console.warn("Error fetching from email registry:", error)
      }
    } catch (error) {
      console.error("Error fetching token prices:", error)
      return null
    }
  }

  public async fetchTokenInformation(address: string) {
    if (!this.pxe || !this.node || !this.currentWallet) {
      throw new Error("PXE or Aztec Node or Kernel Account not initialized")
    }
    const tokenAddress = AztecAddress.fromString(address)

    await this.importTokenContract(tokenAddress)

    // Execute all calls in parallel
    const [decodedName, decodedSymbol, parsedDecimals] = await Promise.all([
      this.getTokenName(tokenAddress),
      this.getTokenSymbol(tokenAddress),
      this.getTokenDecimals(tokenAddress),
    ])

    console.log("tokenName: ", decodedName)
    console.log("tokenSymbol: ", decodedSymbol)
    console.log("tokenDecimals: ", parsedDecimals)

    return {
      name: decodedName,
      symbol: decodedSymbol,
      decimals: parsedDecimals,
    }
  }

  private async getTokenName(tokenAddress: AztecAddress): Promise<string> {
    // Handle different wallet types
    if (this.currentWallet instanceof KernelAccountWalletWithKey) {
      // For KernelAccountWalletWithKey, use simulatePublicCall
      const tokenNameFunctionSignature = "name()"
      const tokenNameFr = await simulatePublicCall(
        this.currentWallet as KernelAccountWalletWithKey, 
        TokenContractArtifact, 
        tokenNameFunctionSignature,
        tokenAddress, 
        []
      )
      if (!tokenNameFr || !tokenNameFr[0] || !tokenNameFr[0][0]) {
        throw new Error("Failed to get token name")
      }
      const pretokenName = tokenNameFr[0][0]
      const tokenName = readFieldCompressedString(pretokenName as Fr)
      
      // Convert hex encoded string to normal characters if it's a hex string
      return tokenName
    } else {
      // For regular AccountWallet, use contract instance
      const tokenInstance = await this.getTokenContract(tokenAddress, this.currentWallet)
      try {
        // Use contract methods directly
        const tokenNameFr = await tokenInstance.methods.name().simulate()
        const tokenName = readFieldCompressedString(tokenNameFr)
        return tokenName
      } catch (error) {
        console.error("Error getting token name:", error)
        throw error
      }
    }
  }

   /**
   * Helper method to get token symbol
   */
   private async getTokenSymbol(tokenAddress: AztecAddress): Promise<string> {

    // Handle different wallet types
    if (this.currentWallet instanceof KernelAccountWalletWithKey) {
      // For KernelAccountWalletWithKey, use simulatePublicCall
      const tokenSymbolFunctionSignature = "symbol()"
      const tokenSymbolFr = await simulatePublicCall(
        this.currentWallet as KernelAccountWalletWithKey, 
        TokenContractArtifact, 
        tokenSymbolFunctionSignature,
        tokenAddress, 
        []
      )
      if (!tokenSymbolFr || !tokenSymbolFr[0] || !tokenSymbolFr[0][0]) {
        throw new Error("Failed to get token symbol")
      }
      const pretokenSymbol = tokenSymbolFr[0][0]
      const tokenSymbol = readFieldCompressedString(pretokenSymbol as Fr)
      // Convert hex encoded string to normal characters if it's a hex string
      return tokenSymbol
    } else {
      // For regular AccountWallet, use contract instance
      const tokenInstance = await this.getTokenContract(tokenAddress, this.currentWallet)
      try {
        // Use contract methods directly
        const tokenSymbolFr = await tokenInstance.methods.symbol().simulate()
        const tokenSymbol = readFieldCompressedString(tokenSymbolFr)  
        return tokenSymbol
      } catch (error) {
        console.error("Error getting token symbol:", error)
        throw error
      }
    }
  }

  /**
   * Helper method to get token decimals
   */
  private async getTokenDecimals(tokenAddress: AztecAddress): Promise<number> {

    // // Handle different wallet types
    if (this.currentWallet instanceof KernelAccountWalletWithKey) {
      // For KernelAccountWalletWithKey, use simulatePublicCall
      const tokenDecimalsFunctionSignature = "decimals()"
      const tokenDecimalsFr = await simulatePublicCall(
        this.currentWallet as KernelAccountWalletWithKey, 
        TokenContractArtifact, 
        tokenDecimalsFunctionSignature,
        tokenAddress, 
        []
      )
      if (!tokenDecimalsFr) throw new Error("Failed to get token decimals")
      const tokenDecimals = tokenDecimalsFr.toString()
      return parseInt(tokenDecimals)
    } else {
      // For regular AccountWallet, use contract instance
      const tokenInstance = await this.getTokenContract(tokenAddress, this.currentWallet)
      try {
        // Use contract methods directly
        const tokenDecimals = await tokenInstance.methods.decimals().simulate()
        return parseInt(tokenDecimals)
      } catch (error) {
        console.error("Error getting token decimals:", error)
        throw error
      }
    }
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
    const options = await getPaymentOptions(this.pxe, true)

    //get the drip contract address as the minter
    const dripperAddress = await AddressStorage.getDripperAddress()
    console.log("dripperAddress: ", dripperAddress)

    try {
      const deploy = await Contract.deploy(
        wallet,
        TokenContractArtifact,
        [token.name, token.symbol, token.decimals, dripperAddress, wallet.getAddress()],
        "constructor_with_minter"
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
      TokenStorage.addToken(token)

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
              const method =
                tokenContract.instance.currentContractClassId.toString() === SIMPLE_TOKEN_CLASS_ID
                  ? "private_balance_of"
                  : "balance_of_private"
              const rawPrivateBalance = await tokenContract
                .withWallet(wallet)
                .methods[method](userAddress)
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

            let functionSignature = ""
            // temp measure to skip public token balance fetching on devnet
            try {
              const args = [userAddress.toField()]
              functionSignature = "balance_of_public((Field))"

              const rawPublicBalance = BigInt(
                (await simulatePublicCall(
                  wallet,
                  tokenContract.artifact,
                  functionSignature,
                  tokenContract.address,
                  args,
                )).toString()
              )
              if (!rawPublicBalance) throw new Error("Failed to get public balance after retries")

              console.log("[tokenService.getBalances] rawPublicBalance: ", rawPublicBalance)
              return Number(formatUnits(rawPublicBalance, token.decimals))
            } catch (error) {
              console.log("[tokenService.getBalances] error: ", error)
              // if (functionSignature === "balance_of_public((Field))") { 
              //   //try to get the balance from the normal way
              //   const balance = await tokenContract.methods.balance_of_public(userAddress.toField()).simulate()
              //   console.log("[tokenService.getBalances] balance: ", balance)
              //   return Number(formatUnits(balance, token.decimals))
              // } else if (functionSignature === "public_balance_of((Field))") {
              //   //try to get the balance from the normal way
              //   const balance = await tokenContract.methods.public_balance_of(userAddress.toField()).simulate()
              //   console.log("[tokenService.getBalances] balance: ", balance)
              //   return Number(formatUnits(balance, token.decimals))
              // } else {
                console.log("[tokenService.getBalances] Could not extract balance from result")
                return 0
              // }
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
    
    try {
    const user = this.currentWallet
    const dripperContract = await this.getDripperContract(user)
    this.emit("status", "initializing", 10)
    const amountToDrip = this.parseAmount(amount, token.address, token.decimals)
    console.log("amountToDrip: ", amountToDrip)

    console.log(
      "[tokenService.dripToken]...",
      "token: ",
      token,
      "amount: ",
      amount,
      "recipient: ",
      user.getAddress().toString(),
      "isPublic: ",
      isPublic,
    )

    //need to add the tracking too

    return createAsyncTransaction(
      async () => {
      const options = await getPaymentOptions(this.pxe)
        console.log("options: ", options)
        this.emit("status", "proving and sending", 40)

        let dripTx
        if (isPublic) {
           dripTx = dripperContract.methods.drip_to_public(token.address, amountToDrip).send(options)
        } else {
           dripTx = dripperContract.methods.drip_to_private(token.address, amountToDrip).send(options)
        }
        const txHash = (await dripTx.getTxHash()).toString()


        return { tx: dripTx, txHash }
      },
      async ({ tx, txHash }) => {
        this.emit("status", "mining", 80)
        await tx.wait({
          timeout: this.timeout,
        })
        this.emit("status", "success", 100, txHash)
        return { txHash }
      },
    )
  } catch (error) {
    console.error("Error dripping tokens:", error)
    this.emit("status", "failed", 100, undefined)
    throw error
  }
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
      const contract = await this.getTokenContract(AztecAddress.fromString(token.address), wallet)
      const mintAmount = this.parseAmount(amount, token.address, token.decimals)
      const options = await getPaymentOptions(this.pxe)
      const isSimpleToken =
        contract.instance.currentContractClassId.toString() === SIMPLE_TOKEN_CLASS_ID

      return createAsyncTransaction(
        // Initialize and send transaction
        async () => {
          try {
            this.emit("status", "proving and sending", 40)
            let mintTx
            if (isPublic) {
              const method = isSimpleToken ? "mint_publicly" : "mint_to_public"
              mintTx = contract.methods[method](recipient, mintAmount).send(options)
            } else {
              const method = isSimpleToken ? "mint_privately" : "mint_to_private"
              mintTx = contract.methods[method](wallet.getAddress(), recipient, mintAmount).send(
                options,
              )
            }

            const txHash = (await mintTx.getTxHash()).toString()

            return { tx: mintTx, txHash }
          } catch (error) {
            console.error("Error initializing send transaction:", error)
            this.emit("status", "failed", 100, undefined)
            throw error
          }
        },
        // Wait for transaction completion
        async ({ tx, txHash }) => {
          try {
            this.emit("status", "mining", 80)

            await tx.wait({
              timeout: this.timeout,
            })

            this.emit("status", "success", 100, txHash)

            return { txHash }
          } catch (error) {
            console.error("Error waiting for send transaction:", error)
            this.emit("status", "failed", 100, txHash)
            throw error
          }
        },
      )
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

    await this.pxe.registerSender(wallet.getAddress())

    this.emit("status", "initializing", 10)

    try {
      const tokenContract = await this.getTokenContract(
        AztecAddress.fromString(token.address),
        wallet,
      )
      const sendAmount = this.parseAmount(amount, token.address, token.decimals)
      const options = await getPaymentOptions(this.pxe, sender !== undefined)

      return createAsyncTransaction(
        // Initialize and send transaction
        async () => {
          try {
            this.emit("status", "constructing", 40)

            let sendTx
            if (sourceView === "public" && destinationView === "public") {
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

              sendTx = tokenContract.methods.transfer_public_to_public(
                wallet.getAddress(),
                recipient,
                sendAmount,
                0,
              ).send(options)
            } else if (sourceView === "private" && destinationView === "private") {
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

              sendTx = tokenContract.methods.transfer_private_to_private(wallet.getAddress(), recipient, sendAmount, 0).send(options)
            } else if (sourceView === "private" && destinationView === "public") {
              console.log(
                "send private to public:",
                wallet.getAddress().toString(),
                "token: ",
                token,
                "recipient: ",
                recipient.toString(),
                "sendAmount: ",
                sendAmount,
              )
              sendTx = tokenContract.methods.transfer_private_to_public(
                wallet.getAddress(),
                recipient,
                sendAmount,
                0,
              ).send(options)
            } else if (sourceView === "public" && destinationView === "private") {
              console.log(
                "send public to private:",
                wallet.getAddress().toString(),
                "token: ",
                token,
                "recipient: ",
                recipient.toString(),
                "sendAmount: ",
                sendAmount,
              )


              sendTx = tokenContract.methods.transfer_public_to_private(wallet.getAddress(), recipient, sendAmount, 0).send(options)
            } else {
              throw new Error("Invalid send type")
            }

            this.emit("status", "proving and sending", 60)

            const txHash = (await sendTx.getTxHash()).toString()

            return { tx: sendTx, txHash }
          } catch (error) {
            console.error("Error initializing send transaction:", error)
            this.emit("status", "failed", 100, undefined)
            throw error
          }
        },
        // Wait for transaction completion
        async ({ tx, txHash }) => {
          try {
            this.emit("status", "mining", 80)
            
            await tx.wait({
              timeout: this.timeout,
            })

            this.emit("status", "success", 100, txHash)

            return { txHash }
          } catch (error) {
            console.error("Error waiting for send transaction:", error)
            this.emit("status", "failed", 100, txHash)
            throw error
          }
        },
      )
    } catch (error) {
      console.error("Error sending tokens:", error)
      this.emit("status", "failed", 100, undefined)
      throw error
    }
  }

  public parseAmount(amount: string, address: string, decimals: number): bigint {
    if (decimals === 0) {
      return BigInt(amount)
    }
    return parseUnits(amount.toString(), decimals)
  }

  public async importTokenContract(address: AztecAddress) {
    let tokenContractMetadata = await this.pxe.getContractMetadata(address)
    console.log("tokenContractMetadata: ", tokenContractMetadata)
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
      const classId = tokenContractMetadata.contractInstance.currentContractClassId

      const supportedTokenClasses = await getSupportedTokenClasses()
      const tokenClass = Object.values(supportedTokenClasses).find(
        (tokenClass) => tokenClass.CLASS_ID === classId.toString(),
      )
      if (!tokenClass) {
        throw new Error("Unsupported token contract")
      }
      tokenContractClass.artifact = tokenClass.ARTIFACT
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

  private async getDripperContract(wallet: AccountWallet) {
    const dripperAddress = await AddressStorage.getDripperAddress()
    if (!dripperAddress) {
      throw new Error("Dripper contract not found")
    }
    return Contract.at(dripperAddress, DripperContractArtifact, wallet)
  }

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
