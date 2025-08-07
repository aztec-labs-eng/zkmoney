import {
  AccountWallet,
  AztecAddress,
  Contract,
  PXE,
  Fr,
  AztecNode,
  SendMethodOptions,
  readFieldCompressedString,
  BatchCall,
  ContractFunctionInteraction,
} from "@aztec/aztec.js"
import { formatUnits, parseUnits } from "viem"
import { EventEmitter } from "eventemitter3"
import {
  simulatePublicCall,
  createAsyncTransaction,
  TokenTransactionResult,
  TESTNET_TIMEOUT,
  EMAIL_REGISTRY_URL,
} from "../utils/index.js"
import { ContractName, ContractService } from "./ContractService.js"
import { getPaymentOptions } from "../fee/getPaymentOptions.js"
import { assert } from "ts-essentials"
import { ObsidionAccountWalletWithKey } from "../obsidion/ObsidionAccountWalletWithKey.js"
import { DripperContract, TokenContract } from "../artifacts/index.js"

export type Balance = {
  privateBalance: number
  publicBalance: number
}

export type Balances = { [key: string]: Balance }

export type Token = {
  address: string
  name: string
  symbol: string
  decimals: number
  logo?: string
}

export class TokenService extends EventEmitter {
  private contractService: ContractService = ContractService.getInstance()

  private constructor(
    public pxe: PXE,
    public node: AztecNode,
    public userWallet: ObsidionAccountWalletWithKey | AccountWallet,
  ) {
    super()
  }

  /**
   * Static factory method to create a TokenService instance with proper async initialization
   * @param pxe PXE instance
   * @param node AztecNode instance
   * @param userWallet User wallet instance
   * @returns Promise<TokenService> - Fully initialized TokenService instance
   */
  public static async create(
    pxe: PXE,
    node: AztecNode,
    userWallet: ObsidionAccountWalletWithKey | AccountWallet,
  ): Promise<TokenService> {
    const instance = new TokenService(pxe, node, userWallet)

    try {
      // Register all contracts concurrently and await them properly
      await Promise.allSettled([
        instance.contractService.registerContractWithName("DAI"),
        instance.contractService.registerContractWithName("USDC"),
        instance.contractService.registerContractWithName("WETH"),
        instance.contractService.registerContractWithName("tokenDripper"),
      ])

      console.log("TokenService initialized with all contracts registered")
    } catch (error) {
      console.error("Error during TokenService initialization:", error)
      // Don't throw here since we want the service to be usable even if some contracts fail to register
    }

    return instance
  }

  private async getTokenInstanceFromAddress(address: AztecAddress) {
    const artifact = await this.contractService.getArtifactForAddress(address)
    if (!artifact) {
      throw new Error("Artifact not found")
    }
    return this.contractService.getContractWithArtifactAndAddress(
      address,
      this.userWallet,
      artifact,
    )
  }

  public async deployToken(
    name: string,
    symbol: string,
    decimals: number,
    deployerWallet?: ObsidionAccountWalletWithKey | AccountWallet,
    minter?: AztecAddress,
    options?: SendMethodOptions,
  ): Promise<TokenContract> {
    deployerWallet = deployerWallet ?? this.userWallet

    console.log(
      "[TokenTransactionService.deployToken]...",
      "wallet: ",
      deployerWallet.getAddress().toString(),
      "token: ",
      name,
    )
    minter = minter ?? (await this.contractService.getContractAddress("tokenDripper"))
    const tokenArtifact = await this.contractService.getArtifactForContract(symbol as ContractName)

    try {
      options = options ?? (await getPaymentOptions(true))

      const deploy = await Contract.deploy(
        deployerWallet,
        tokenArtifact,
        [name, symbol, decimals, minter, deployerWallet.getAddress()],
        "constructor_with_minter",
      )
        .send({
          contractAddressSalt: Fr.random(),
          universalDeploy: true,
          ...options,
        })
        .wait({
          timeout: TESTNET_TIMEOUT,
        })

      this.contractService.setContractAddress(symbol as ContractName, deploy.contract.address)

      return deploy.contract as TokenContract
    } catch (error) {
      console.error("Error deploying contract:", error)
      throw error
    }
  }

  /**
   * Convert a human-readable amount to the raw token amount based on decimals
   * @param amount The human-readable amount as a string
   * @param tokenAddress The token contract address
   * @param decimals The token's decimal places (optional - will be fetched if not provided)
   * @returns The parsed raw amount as a bigint
   */
  public async parseAmount(
    amount: string | number,
    tokenAddress: AztecAddress,
    decimals?: number,
  ): Promise<bigint> {
    // If decimals not provided, fetch from token contract
    if (decimals === undefined) {
      decimals = await this.getTokenDecimals(tokenAddress)
    }

    try {
      // Convert from human-readable format to raw token units
      return parseUnits(amount.toString(), decimals)
    } catch (error) {
      console.error("Error parsing amount:", error)
      throw new Error(`Invalid amount format: ${amount}`)
    }
  }

  /**
   * Format a raw token amount to a human-readable string with proper decimals
   * @param amount The raw token amount (bigint or number)
   * @param tokenAddress The token contract address
   * @param decimals The token's decimal places (optional - will be fetched if not provided)
   * @returns The formatted amount as a string
   */
  public async formatAmount(
    amount: bigint | number,
    tokenAddress: AztecAddress,
    decimals?: number,
  ): Promise<string> {
    // If decimals not provided, fetch from token contract
    if (decimals === undefined) {
      decimals = await this.getTokenDecimals(tokenAddress)
    }

    try {
      // Convert from raw token units to human-readable format
      return formatUnits(BigInt(amount), decimals)
    } catch (error) {
      console.error("Error formatting amount:", error)
      throw new Error(`Invalid amount format: ${amount}`)
    }
  }

  /**
   * Send tokens from one address to another with various privacy options
   * @param userWallet The wallet to send from
   * @param tokenAddress The token contract address
   * @param recipient The recipient address
   * @param amount The amount to send (will be parsed according to token decimals)
   * @param sourceView Whether the source is "public" or "private"
   * @param destinationView Whether the destination is "public" or "private"
   * @param options Send method options
   * @param useRawAmount If true, the amount is already in raw token units (no parsing needed)
   * @returns Async transaction with transaction hash
   */
  public async sendToken(
    token: Token,
    recipient: AztecAddress,
    amount: string,
    sourceView: "public" | "private",
    destinationView: "public" | "private",
    userWallet?: ObsidionAccountWalletWithKey | AccountWallet,
    options?: SendMethodOptions,
    useRawAmount: boolean = false,
  ) {
    if (Number(amount) <= 0) {
      throw new Error("Send amount must be greater than zero")
    }

    userWallet = userWallet ?? this.userWallet

    this.emit("status", "initializing", 10)

    const tokenAddress = AztecAddress.fromString(token.address)

    const tokenInstance = await this.getTokenInstanceFromAddress(tokenAddress)
    if (!tokenInstance) {
      throw new Error("Token instance not found")
    }

    // Get the token decimals for parsing the amount
    const tokenInfo = await this.fetchTokenInformation(token)

    // Parse the amount to raw token units if needed
    const rawAmount = useRawAmount
      ? BigInt(amount)
      : await this.parseAmount(amount, tokenAddress, tokenInfo.decimals)

    options = options ?? (await getPaymentOptions())

    try {
      return createAsyncTransaction(
        // Initialize and send transaction
        async () => {
          try {
            this.emit("status", "constructing", 40)

            let sendTx

            // Determine the appropriate method based on source and destination
            if (sourceView === "public" && destinationView === "public") {
              console.log(
                "send public to public:",
                userWallet.getAddress().toString(),
                "tokenAddress: ",
                tokenAddress.toString(),
                "recipient: ",
                recipient.toString(),
                "amount: ",
                rawAmount.toString(),
                "(human readable: ",
                await this.formatAmount(rawAmount, tokenAddress, tokenInfo.decimals),
                ")",
              )

              sendTx = tokenInstance
                .withWallet(userWallet)
                .methods.transfer_public_to_public(
                  userWallet.getAddress(),
                  recipient,
                  rawAmount,
                  0, // nonce
                )
                .send(options)
            } else if (sourceView === "private" && destinationView === "private") {
              console.log(
                "send private to private:",
                userWallet.getAddress().toString(),
                "tokenAddress: ",
                tokenAddress.toString(),
                "recipient: ",
                recipient.toString(),
                "amount: ",
                rawAmount.toString(),
                "(human readable: ",
                await this.formatAmount(rawAmount, tokenAddress, tokenInfo.decimals),
                ")",
              )

              sendTx = tokenInstance
                .withWallet(userWallet)
                .methods.transfer_private_to_private(
                  userWallet.getAddress(),
                  recipient,
                  rawAmount,
                  0,
                )
                .send(options)
            } else if (sourceView === "private" && destinationView === "public") {
              console.log(
                "send private to public:",
                userWallet.getAddress().toString(),
                "tokenAddress: ",
                tokenAddress.toString(),
                "recipient: ",
                recipient.toString(),
                "amount: ",
                rawAmount.toString(),
                "(human readable: ",
                await this.formatAmount(rawAmount, tokenAddress, tokenInfo.decimals),
                ")",
              )

              sendTx = tokenInstance
                .withWallet(userWallet)
                .methods.transfer_private_to_public(
                  userWallet.getAddress(),
                  recipient,
                  rawAmount,
                  0, // nonce
                )
                .send(options)
            } else if (sourceView === "public" && destinationView === "private") {
              console.log(
                "send public to private:",
                userWallet.getAddress().toString(),
                "tokenAddress: ",
                tokenAddress.toString(),
                "recipient: ",
                recipient.toString(),
                "amount: ",
                rawAmount.toString(),
                "(human readable: ",
                await this.formatAmount(rawAmount, tokenAddress, tokenInfo.decimals),
                ")",
              )

              sendTx = tokenInstance
                .withWallet(userWallet)
                .methods.transfer_public_to_private(
                  userWallet.getAddress(),
                  recipient,
                  rawAmount,
                  0,
                )
                .send(options)
            } else {
              throw new Error("Invalid source or destination view")
            }

            this.emit("status", "proving and sending", 60)

            const txHash = (await sendTx.getTxHash()).toString()

            return {
              tx: sendTx,
              txHash,
              amount: rawAmount,
              humanReadableAmount: await this.formatAmount(
                rawAmount,
                tokenAddress,
                tokenInfo.decimals,
              ),
              recipient,
            }
          } catch (error: unknown) {
            console.error("Error initializing send transaction:", error)
            this.emit("status", "failed", 100, undefined)
            throw error
          }
        },
        // Wait for transaction completion
        async ({ tx, txHash, amount, humanReadableAmount, recipient }) => {
          try {
            // Mining step
            this.emit("status", "mining", 80)

            const receipt = await tx.wait({
              timeout: TESTNET_TIMEOUT,
            })

            this.emit("status", "success", 100, txHash)

            return {
              txHash,
              receipt,
              amount,
              humanReadableAmount,
              recipient: recipient.toString(),
            }
          } catch (error) {
            console.error("Send transaction failed during wait:", error)
            this.emit("status", "failed", 100, txHash)
            throw new Error(error instanceof Error ? error.message : "Send transaction failed")
          }
        },
      )
    } catch (error) {
      console.error("Send transaction failed:", error)
      this.emit("status", "failed", 100, undefined)
      throw new Error(error instanceof Error ? error.message : "Send transaction failed")
    }
  }

  async mintToken(
    token: Token,
    amount: string,
    recipient: AztecAddress,
    isPublic: boolean,
    userWallet?: ObsidionAccountWalletWithKey | AccountWallet,
  ): Promise<TokenTransactionResult> {
    if (amount === "0") {
      throw new Error("Mint amount cannot be zero")
    }

    userWallet = userWallet ?? this.userWallet

    console.log(
      "[tokenService.mintToken]...",
      "wallet: ",
      userWallet.getAddress().toString(),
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
      const options = await getPaymentOptions()

      if (isPublic) {
        return this.mintTokensPublic(tokenAddress, amount, recipient, userWallet, options)
      } else {
        return this.mintTokensPrivate(tokenAddress, amount, recipient, userWallet, options)
      }
    } catch (error) {
      console.error("Error minting tokens:", error)
      this.emit("status", "failed", 100, undefined)
      throw error
    }
  }

  /**
   * Mint tokens to a public address with proper decimal handling
   * @param userWallet The wallet to mint to
   * @param tokenAddress The token contract address
   * @param amount The amount to mint (human readable)
   * @param options Send method options
   * @param useRawAmount If true, the amount is already in raw token units (no parsing needed)
   * @returns Async transaction with transaction hash
   */
  public async mintTokensPublic(
    tokenAddress: AztecAddress,
    amount: number | string,
    recipient: AztecAddress,
    userWallet?: ObsidionAccountWalletWithKey | AccountWallet,
    options?: SendMethodOptions,
    useRawAmount: boolean = false,
  ) {
    userWallet = userWallet ?? this.userWallet

    const tokenInstance = await this.getTokenInstanceFromAddress(tokenAddress)
    if (!tokenInstance) {
      throw new Error("Token instance not found")
    }

    // Get the token decimals for parsing the amount
    const tokenInfo = await this.fetchTokenInformation(tokenAddress.toString())

    // Parse the amount to raw token units if needed
    const rawAmount = useRawAmount
      ? BigInt(amount)
      : await this.parseAmount(amount, tokenAddress, tokenInfo.decimals)

    try {
      return createAsyncTransaction(
        // Initialize and send transaction
        async () => {
          try {
            this.emit("status", "constructing", 40)
            const call = tokenInstance
              .withWallet(userWallet)
              .methods.mint_to_public(recipient, rawAmount)

            // Emit proving status
            this.emit("status", "proving and sending", 60)

            const txResponse = call.send(options)

            // Get transaction hash immediately
            const txHash = (await txResponse.getTxHash()).toString()

            return {
              tx: txResponse,
              txHash,
              amount: rawAmount,
              humanReadableAmount: await this.formatAmount(
                rawAmount,
                tokenAddress,
                tokenInfo.decimals,
              ),
            }
          } catch (error: unknown) {
            console.error("Token minting initialization failed:", error)
            this.emit("status", "failed", 100, undefined)
            throw error
          }
        },
        // Wait for transaction completion
        async ({ tx, txHash, amount, humanReadableAmount }) => {
          try {
            // Mining step
            this.emit("status", "mining", 80)

            const receipt = await tx.wait({
              timeout: TESTNET_TIMEOUT,
            })

            this.emit("status", "success", 100, txHash)

            return {
              txHash,
              receipt,
              amount,
              humanReadableAmount,
            }
          } catch (error) {
            console.error("Token minting failed during wait:", error)
            this.emit("status", "failed", 100, txHash)
            throw new Error(error instanceof Error ? error.message : "Token minting failed")
          }
        },
      )
    } catch (error) {
      console.error("Token minting failed:", error)
      this.emit("status", "failed", 100, undefined)
      throw new Error(error instanceof Error ? error.message : "Token minting failed")
    }
  }

  /**
   * Mint tokens to a private address with proper decimal handling
   * @param userWallet The wallet to mint to
   * @param tokenAddress The token contract address
   * @param amount The amount to mint (human readable)
   * @param options Send method options
   * @param useRawAmount If true, the amount is already in raw token units (no parsing needed)
   * @returns Async transaction with transaction hash
   */
  public async mintTokensPrivate(
    tokenAddress: AztecAddress,
    amount: number | string,
    recipient: AztecAddress,
    userWallet?: ObsidionAccountWalletWithKey | AccountWallet,
    options?: SendMethodOptions,
    useRawAmount: boolean = false,
  ) {
    userWallet = userWallet ?? this.userWallet

    const tokenInstance = await this.getTokenInstanceFromAddress(tokenAddress)
    if (!tokenInstance) {
      throw new Error("Token instance not found")
    }

    // Get the token decimals for parsing the amount
    const tokenInfo = await this.fetchTokenInformation(tokenAddress.toString())

    // Parse the amount to raw token units if needed
    const rawAmount = useRawAmount
      ? BigInt(amount)
      : await this.parseAmount(amount, tokenAddress, tokenInfo.decimals)

    console.log("rawAmount in mintTokensPrivate: ", rawAmount)
    try {
      return createAsyncTransaction(
        async () => {
          this.emit("status", "constructing", 40)
          const call = tokenInstance
            .withWallet(userWallet)
            .methods.mint_to_private(userWallet.getAddress(), recipient, rawAmount)
          this.emit("status", "proving and sending", 60)
          const txResponse = call.send(options)
          const txHash = (await txResponse.getTxHash()).toString()
          return {
            tx: txResponse,
            txHash,
            amount: rawAmount,
            humanReadableAmount: await this.formatAmount(
              rawAmount,
              tokenAddress,
              tokenInfo.decimals,
            ),
          }
        },
        async ({ tx, txHash, amount, humanReadableAmount }) => {
          this.emit("status", "mining", 80)
          const receipt = await tx.wait({
            timeout: TESTNET_TIMEOUT,
          })
          this.emit("status", "success", 100, txHash)
          return {
            txHash,
            receipt,
            amount,
            humanReadableAmount,
          }
        },
      )
    } catch (error) {
      console.error("Token minting failed:", error)
      throw new Error(error instanceof Error ? error.message : "Token minting failed")
    }
  }

  //do not think this is needed here, can probs remove
  public async getTokenPrice(symbol: string[] = ["weth"]) {
    try {
      // First try to get from the email registry server
      try {
        const response = await fetch(`${EMAIL_REGISTRY_URL}/api/prices/prices`)

        if (response.ok) {
          const data = await response.json()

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

  public async fetchTokenInformation(token: Token | string) {
    if (!this.pxe || !this.node || !this.userWallet) {
      throw new Error("PXE or Aztec Node or Obsidion Account not initialized")
    }

    let tokenAddress: AztecAddress
    if (typeof token !== "string") {
      tokenAddress = AztecAddress.fromString(token.address)
      if (token.decimals !== 0 && token.name !== "" && token.symbol !== "") {
        return {
          name: token.name,
          symbol: token.symbol,
          decimals: token.decimals,
        }
      }
    } else {
      tokenAddress = AztecAddress.fromString(token)
    }

    try {
      await this.contractService.registerContractWithAddress(tokenAddress)
    } catch (error) {
      console.error("Error registering token contract:", error)
    }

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

  /**
   * Helper method to get token name
   */
  private async getTokenName(tokenAddress: AztecAddress): Promise<string> {
    const artifact = await this.contractService.getArtifactForAddress(tokenAddress)

    // Handle different wallet types
    if (this.userWallet instanceof ObsidionAccountWalletWithKey) {
      // For AccountWallet, use simulatePublicCall
      const tokenNameFunctionSignature = "name()"
      const tokenNameFr = await simulatePublicCall(
        this.userWallet,
        artifact,
        tokenNameFunctionSignature,
        tokenAddress,
        [],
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
      const tokenInstance = await this.getTokenInstanceFromAddress(tokenAddress)
      if (!tokenInstance) {
        throw new Error("Token instance not found")
      }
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
    const artifact = await this.contractService.getArtifactForAddress(tokenAddress)

    // Handle different wallet types
    if (this.userWallet instanceof ObsidionAccountWalletWithKey) {
      // For AccountWallet, use simulatePublicCall
      const tokenSymbolFunctionSignature = "symbol()"
      const tokenSymbolFr = await simulatePublicCall(
        this.userWallet,
        artifact,
        tokenSymbolFunctionSignature,
        tokenAddress,
        [],
      )
      console.log("tokenSymbolFr: ", tokenSymbolFr)
      if (!tokenSymbolFr || !tokenSymbolFr[0] || !tokenSymbolFr[0][0]) {
        throw new Error("Failed to get token symbol")
      }
      const pretokenSymbol = tokenSymbolFr[0][0]
      const tokenSymbol = readFieldCompressedString(pretokenSymbol as Fr)
      // Convert hex encoded string to normal characters if it's a hex string
      return tokenSymbol
    } else {
      // For regular AccountWallet, use contract instance
      const tokenInstance = await this.getTokenInstanceFromAddress(tokenAddress)
      if (!tokenInstance) {
        throw new Error("Token instance not found")
      }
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
    const artifact = await this.contractService.getArtifactForAddress(tokenAddress)

    // Handle different wallet types
    if (this.userWallet instanceof ObsidionAccountWalletWithKey) {
      // For AccountWallet, use simulatePublicCall
      const tokenDecimalsFunctionSignature = "decimals()"
      const tokenDecimalsFr = await simulatePublicCall(
        this.userWallet,
        artifact,
        tokenDecimalsFunctionSignature,
        tokenAddress,
        [],
      )
      if (!tokenDecimalsFr) throw new Error("Failed to get token decimals")
      const tokenDecimals = tokenDecimalsFr.toString()
      return parseInt(tokenDecimals)
    } else {
      // For regular AccountWallet, use contract instance
      const tokenInstance = await this.getTokenInstanceFromAddress(tokenAddress)
      if (!tokenInstance) {
        throw new Error("Token instance not found")
      }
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

  public async getBalances(
    tokens: Token[],
    wallet?: ObsidionAccountWalletWithKey | AccountWallet,
  ): Promise<Balances | undefined> {
    wallet = wallet ?? this.userWallet

    console.log(
      "[tokenService.getBalances]...",
      "userAddress: ",
      wallet.getAddress().toString(),
      "tokens: ",
      tokens,
      "wallet: ",
      wallet?.getAddress().toString(),
    )
    assert(this.pxe, "No pxe set. Please call setupTokens first.")

    const balances: Balances = {}

    try {
      // Create an array of promises for all token balance fetches
      const balancePromises = tokens.map(async (token) => {
        const tokenAddress = AztecAddress.fromString(token.address)

        // Fetch private and public balances concurrently
        const [privateBalanceResult, publicBalanceResult] = await Promise.all([
          // Private balance
          (async () => {
            try {
              const rawPrivateBalance = await this.getPrivateBalance(
                tokenAddress,
                wallet.getAddress(),
              )
              return Number(formatUnits(rawPrivateBalance, token.decimals))
            } catch (error) {
              console.error(`Error fetching private balance for token ${token.address}:`, error)
              return 0
            }
          })(),

          // Public balance
          (async () => {
            try {
              const rawPublicBalance = await this.getPublicBalance(
                tokenAddress,
                wallet.getAddress(),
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
      tokens.forEach((token) => {
        if (!token.address) {
          balances[token.address] = { privateBalance: 0, publicBalance: 0 }
        }
      })

      return balances
    } catch (error) {
      console.error("Error fetching balances:", error)
      throw error
    }
  }
  // public async getBalances(
  //   tokens: Token[],
  //   wallet?: ObsidionAccountWalletWithKey | AccountWallet,
  //   options?: {
  //     onlyPrivate?: boolean
  //     onlyPublic?: boolean
  //   },
  // ): Promise<Balances | undefined> {
  //   options = options ?? {}

  //   if (options.onlyPrivate && options.onlyPublic) {
  //     throw new Error("Cannot specify both onlyPrivate and onlyPublic")
  //   }

  //   wallet = wallet ?? this.userWallet

  //   console.log(
  //     "[tokenService.getBalances]...",
  //     "userAddress: ",
  //     wallet.getAddress().toString(),
  //     "tokens: ",
  //     tokens,
  //     "wallet: ",
  //     wallet?.getAddress().toString(),
  //   )
  //   assert(this.pxe, "No pxe set. Please call setupTokens first.")

  //   const balances: Balances = {}

  //   try {
  //     // Create an array of promises for all token balance fetches
  //     const publicBalancePromises = tokens.map(async (token) => {
  //       try {
  //         const rawPublicBalance = await this.getPublicBalance(
  //           AztecAddress.fromString(token.address),
  //           wallet.getAddress(),
  //         )
  //         console.log("rawPublicBalance: ", rawPublicBalance)
  //         return Number(formatUnits(rawPublicBalance, token.decimals))
  //       } catch (error) {
  //         console.log(`Error fetching public balance for token ${token.address}:`, error)
  //         return 0
  //       }
  //     })

  //     const privateBalancePromises = async (
  //       tokens: Token[],
  //       wallet: ObsidionAccountWalletWithKey | AccountWallet,
  //     ): Promise<number[]> => {
  //       if (tokens.length === 0) {
  //         return []
  //       }
  //       try {
  //         const simulateCalls: ContractFunctionInteraction[] = await Promise.all(
  //           tokens.map(async (token): Promise<ContractFunctionInteraction> => {
  //             const tokenInstance = await this.getTokenInstanceFromAddress(
  //               AztecAddress.fromString(token.address),
  //             )
  //             if (!tokenInstance) {
  //               throw new Error("Token instance not found")
  //             }
  //             return tokenInstance.methods.balance_of_private(wallet.getAddress())
  //           }),
  //         )

  //         const rawPrivateBalances = await new BatchCall(wallet, simulateCalls).simulate({
  //           skipTxValidation: true,
  //           skipFeeEnforcement: true,
  //         })
  //         console.log("rawPrivateBalances: ", rawPrivateBalances)

  //         const privateBalances = rawPrivateBalances.map((balance: bigint, index: number) => {
  //           return Number(formatUnits(balance, tokens[index]?.decimals ?? 0))
  //         })

  //         console.log("privateBalances: ", privateBalances)

  //         return privateBalances
  //       } catch (error) {
  //         console.log(
  //           `Error fetching private balance for token ${tokens[0]?.address ?? "unknown"}:`,
  //           error,
  //         )
  //         return []
  //       }
  //     }

  //     // Wait for all balance fetches to complete
  //     const publicBalances = await Promise.all([...publicBalancePromises])
  //     console.log("publicBalances: ", publicBalances)
  //     const privateBalances = await privateBalancePromises(tokens, wallet)
  //     console.log("privateBalances: ", privateBalances)

  //     assert(
  //       publicBalances.length === privateBalances.length,
  //       "Public and private balances must have the same length",
  //     )

  //     const results = publicBalances.map((publicBalance, index) => {
  //       return {
  //         address: tokens[index]?.address ?? "unknown",
  //         balances: {
  //           publicBalance,
  //           privateBalance: privateBalances[index] ?? 0,
  //         },
  //       }
  //     })
  //     // Populate the balances object
  //     results.forEach((result) => {
  //       balances[result.address] = result.balances
  //     })

  //     // Add zero balances for invalid addresses
  //     tokens.forEach((token) => {
  //       if (!token.address) {
  //         balances[token.address] = { privateBalance: 0, publicBalance: 0 }
  //       }
  //     })

  //     return balances
  //   } catch (error) {
  //     console.error("Error fetching balances:", error)
  //     throw error
  //   }
  // }

  /**
   * Get a raw public balance for a specific token and address
   * @param tokenAddress The token contract address
   * @param userAddress The user address to check the balance for
   * @returns The raw public balance as a bigint
   */
  public async getPublicBalance(
    tokenAddress: AztecAddress,
    userAddress: AztecAddress,
    userWallet?: ObsidionAccountWalletWithKey | AccountWallet,
  ): Promise<bigint> {
    userWallet = userWallet ?? this.userWallet

    try {
      const tokenInstance = await this.getTokenInstanceFromAddress(tokenAddress)
      if (!tokenInstance) {
        throw new Error("Token instance not found")
      }

      // Check if the user wallet is AccountWallet or regular AccountWallet
      if (this.userWallet instanceof ObsidionAccountWalletWithKey) {
        // For AccountWallet, use simulatePublicCall
        const artifact = await this.contractService.getArtifactForAddress(tokenAddress)

        const args = [userAddress.toField()]
        const functionSignature = "balance_of_public((Field))"

        const rawPublicBalance = BigInt(
          (
            await simulatePublicCall(
              this.userWallet,
              artifact,
              functionSignature,
              tokenAddress,
              args,
            )
          ).toString(),
        )

        return rawPublicBalance
      } else {
        // For regular AccountWallet, use contract instance directly
        const rawPublicBalance = await tokenInstance.methods
          .balance_of_public(userAddress)
          .simulate()
        return BigInt(rawPublicBalance.toString())
      }
    } catch (error) {
      console.error(`Error fetching public balance for token ${tokenAddress.toString()}:`, error)
      throw error
    }
  }

  /**
   * Get a raw private balance for a specific token and address
   * @param tokenAddress The token contract address
   * @param userAddress The user address to check the balance for
   * @returns The raw private balance as a bigint
   */
  public async getPrivateBalance(
    tokenAddress: AztecAddress,
    userAddress: AztecAddress,
    userWallet?: ObsidionAccountWalletWithKey | AccountWallet,
  ): Promise<bigint> {
    userWallet = userWallet ?? this.userWallet

    try {
      const tokenInstance = await this.getTokenInstanceFromAddress(tokenAddress)
      if (!tokenInstance) {
        throw new Error("Token instance not found")
      }

      try {
        // Different token contracts might use different method names
        let method = "balance_of_private"

        // Check if the method exists, if not try the alternate method name
        if (!tokenInstance.methods[method]) {
          method = "private_balance_of"
        }

        const rawPrivateBalance = await tokenInstance.methods[method](userAddress).simulate()
        console.log("rawPrivateBalance in getPrivateBalance: ", rawPrivateBalance)
        return BigInt(rawPrivateBalance.toString())
      } catch (error) {
        console.error(`Error fetching private balance for token ${tokenAddress.toString()}:`, error)
        throw error
      }
    } catch (error) {
      console.error(`Error getting token instance for ${tokenAddress.toString()}:`, error)
      throw error
    }
  }

  /**
   * Get both public and private raw balances for a specific token and address
   * @param tokenAddress The token contract address
   * @param userAddress The user address to check the balance for
   * @returns Object containing both raw public and private balances
   */
  public async getBalancesForAddress(
    tokenAddress: AztecAddress,
    userAddress: AztecAddress,
  ): Promise<{ publicBalance: bigint; privateBalance: bigint }> {
    // Run balance requests in parallel for efficiency
    const [publicBalance, privateBalance] = await Promise.all([
      this.getPublicBalance(tokenAddress, userAddress),
      this.getPrivateBalance(tokenAddress, userAddress),
    ])

    return {
      publicBalance,
      privateBalance,
    }
  }

  public async dripToken(
    token: Token,
    amount: string,
    isPublic: boolean,
    userWallet?: ObsidionAccountWalletWithKey | AccountWallet,
  ) {
    userWallet = userWallet ?? this.userWallet

    if (amount === "0") {
      throw new Error("Drip amount cannot be zero")
    }

    const tokenAddress = AztecAddress.fromString(token.address)

    const dripperContract = (await this.contractService.getContract(
      "tokenDripper",
      this.userWallet,
    )) as DripperContract

    // Get the token decimals for parsing the amount
    const tokenInfo = await this.fetchTokenInformation(token)
    console.log("tokenInfo in dripToken: ", tokenInfo)

    this.emit("status", "initializing", 10)
    // Parse the amount to raw token units if needed
    const rawAmount = await this.parseAmount(amount, tokenAddress, tokenInfo.decimals)
    console.log("rawAmount in dripToken: ", rawAmount)

    try {
      return createAsyncTransaction(
        async () => {
          this.emit("status", "constructing", 40)

          const options = await getPaymentOptions()
          console.log("options: ", options)
          this.emit("status", "proving and sending", 40)

          let dripTx
          if (isPublic) {
            dripTx = dripperContract.methods.drip_to_public(tokenAddress, rawAmount).send(options)
          } else {
            dripTx = dripperContract.methods.drip_to_private(tokenAddress, rawAmount).send(options)
          }
          const txHash = (await dripTx.getTxHash()).toString()

          return {
            tx: dripTx,
            txHash,
            amount: rawAmount,
            humanReadableAmount: await this.formatAmount(
              rawAmount,
              tokenAddress,
              tokenInfo.decimals,
            ),
          }
        },
        async ({ tx, txHash }) => {
          this.emit("status", "mining", 80)
          await tx.wait({
            timeout: TESTNET_TIMEOUT,
          })
          this.emit("status", "success", 100, txHash)
          return { txHash }
        },
      )
    } catch (error: any) {
      console.error("Error dripping tokens:", error)
      this.emit("status", "failed", 100, undefined)
      throw error
    }
  }
}
