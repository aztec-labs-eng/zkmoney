import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Contract } from "@aztec/aztec.js/contracts"
import { Fr } from "@aztec/aztec.js/fields"
import { SendInteractionOptions } from "@aztec/aztec.js/contracts"
import { readFieldCompressedString } from "@aztec/aztec.js/utils"
import { Account } from "@aztec/aztec.js/account"
import { formatUnits, parseUnits } from "viem"
import { EventEmitter } from "eventemitter3"
import {
  simulatePublicCall,
  createAsyncTransaction,
  TokenTransactionResult,
  TESTNET_TIMEOUT,
  EMAIL_REGISTRY_URL,
  Visibility,
  QueueStatus,
  TransactionProgress,
} from "../utils/index.js"
import { ContractName, ContractService, DEFAULT_CONTRACTS } from "./index.js"
import { ObsidionAccount } from "../obsidion/ObsidionAccount.js"
import { DripperContract, TokenContract } from "../artifacts/index.js"
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js"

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
  private contractRegistrationPromise: Promise<PromiseSettledResult<void>[]> | null = null

  private constructor(public wallet: ObsidionWallet, public account: ObsidionAccount | Account) {
    super()
  }

  /**
   * Static factory method to create a TokenService instance with proper async initialization
   * @param wallet ObsidionWallet instance
   * @param account Account instance
   * @returns Promise<TokenService> - Fully initialized TokenService instance
   */
  public static async create(
    wallet: ObsidionWallet,
    account: ObsidionAccount | Account,
  ): Promise<TokenService> {
    const holderAccount = (await wallet.getAccounts()).some((acc) =>
      acc.item.equals(account.getAddress()),
    )

    if (!holderAccount) {
      throw new Error("Account not found in wallet")
    }

    const instance = new TokenService(wallet, account)

    // Store the registration promise without awaiting it
    instance.contractRegistrationPromise = Promise.allSettled([
      instance.contractService.registerContractWithName(DEFAULT_CONTRACTS.DAI),
      instance.contractService.registerContractWithName(DEFAULT_CONTRACTS.USDC),
      instance.contractService.registerContractWithName(DEFAULT_CONTRACTS.WETH),
      instance.contractService.registerContractWithName(DEFAULT_CONTRACTS.tokenDripper),
    ])

    // Set up completion logging without blocking
    instance.contractRegistrationPromise.catch((error) => {
      console.error("Error during TokenService initialization:", error)
    })

    return instance
  }

  /**
   * Ensures contract registration is complete before proceeding
   */
  private async ensureContractsRegistered(): Promise<void> {
    if (this.contractRegistrationPromise) {
      await this.contractRegistrationPromise
    }
  }

  public async setAccount(account: Account) {
    const holderAccount = (await this.wallet.getAccounts()).some((acc) =>
      acc.item.equals(account.getAddress()),
    )

    if (!holderAccount) {
      throw new Error("Account not found in wallet")
    }

    this.account = account
  }

  /**
   * Deploys a new instance of the Dripper contract
   * @param deployerAccount The account to deploy the dripper contract
   * @param options The options for the deploy transaction
   * @returns The deployed dripper contract
   */
  public async deployDripper(
    deployerAccount: Account = this.account,
    options?: SendInteractionOptions,
  ): Promise<DripperContract> {
    await this.ensureContractsRegistered()

    console.log(
      "[TokenService.deployDripper]...",
      "account: ",
      deployerAccount.getAddress().toString(),
    )

    const dripperArtifact = await this.contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.tokenDripper,
    )

    try {
      options =
        options ?? (await this.wallet.getDefaultPaymentOptions(deployerAccount.getAddress(), true))

      const dripper = await DripperContract.deploy(this.wallet, dripperArtifact)
        .send({
          ...options,
          contractAddressSalt: Fr.random(),
          universalDeploy: true,
        })
        .wait({ timeout: TESTNET_TIMEOUT })

      await this.contractService.setContractAddress(
        DEFAULT_CONTRACTS.tokenDripper,
        dripper.contract.address,
      )

      return dripper.contract as DripperContract
    } catch (error) {
      console.error("Error deploying dripper:", error)
      throw error
    }
  }

  /**
   * Deploys a new instance of the Token contract
   * @param name The name of the token
   * @param symbol The symbol of the token
   * @param decimals The number of decimals of the token
   * @param minter The minter of the token
   * @param deployerAccount The account to deploy the token contract
   * @param options The options for the deploy transaction
   * @returns The deployed token contract
   */
  public async deployToken(
    name: string,
    symbol: string,
    decimals: number,
    minter?: AztecAddress,
    deployerAccount: Account = this.account,
    options?: SendInteractionOptions,
  ): Promise<TokenContract> {
    await this.ensureContractsRegistered()

    console.log(
      "[TokenService.deployToken]...",
      "account: ",
      deployerAccount.getAddress().toString(),
      "token: ",
      name,
    )

    minter =
      minter ?? (await this.contractService.getContractAddress(DEFAULT_CONTRACTS.tokenDripper))
    const tokenArtifact = await this.contractService.getArtifactForContract(symbol as ContractName)

    try {
      options =
        options ?? (await this.wallet.getDefaultPaymentOptions(deployerAccount.getAddress(), true))

      const deploy = await Contract.deploy(
        this.wallet,
        tokenArtifact,
        [name, symbol, decimals, minter, deployerAccount.getAddress()],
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

      await this.contractService.setContractAddress(symbol as ContractName, deploy.contract.address)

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
    console.log("[parseAmount] ═══════════════════════════════════════════")
    console.log("[parseAmount] Input amount:", amount, "type:", typeof amount)
    console.log("[parseAmount] tokenAddress:", tokenAddress.toString())
    console.log("[parseAmount] decimals provided:", decimals)

    // If decimals not provided, fetch from token contract
    if (decimals === undefined) {
      console.log("[parseAmount] Fetching decimals from token contract...")
      decimals = await this.getTokenDecimals(tokenAddress)
      console.log("[parseAmount] Fetched decimals:", decimals)
    }

    try {
      console.log("[parseAmount] Calling parseUnits with:", amount.toString(), decimals)
      // Convert from human-readable format to raw token units
      const result = parseUnits(amount.toString(), decimals)
      console.log("[parseAmount] parseUnits result:", result?.toString?.() ?? "NO_TOSTRING")
      console.log("[parseAmount] parseUnits result type:", typeof result)
      console.log("[parseAmount] parseUnits result === undefined:", result === undefined)
      console.log("[parseAmount] parseUnits result === null:", result === null)
      console.log("[parseAmount] ═══════════════════════════════════════════")
      return result
    } catch (error: any) {
      console.error("[parseAmount] ERROR:", error?.message ?? error)
      console.error("[parseAmount] ERROR stack:", error?.stack)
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
   * @param token The token to send
   * @param recipient The recipient address
   * @param amount The amount to send (will be parsed according to token decimals)
   * @param sourceView Whether the source is "public" or "private"
   * @param destinationView Whether the destination is "public" or "private"
   * @param userAccount The account to send from
   * @param options Send method options
   * @param useRawAmount If true, the amount is already in raw token units (no parsing needed)
   * @returns Async transaction with transaction hash
   */
  public async sendToken(
    token: Token,
    recipient: AztecAddress,
    amount: string,
    sourceView: Visibility,
    destinationView: Visibility,
    userAccount: Account = this.account,
    options?: SendInteractionOptions,
    useRawAmount: boolean = false,
  ) {
    if (Number(amount) <= 0) {
      throw new Error("Send amount must be greater than zero")
    }

    this.emit("status", QueueStatus.INITIALIZING, TransactionProgress.INITIALIZING)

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

    options =
      options ?? (await this.wallet.getDefaultPaymentOptions(userAccount.getAddress(), false))

    try {
      return createAsyncTransaction(
        // Initialize and send transaction
        async () => {
          try {
            const humanReadableAmount = await this.formatAmount(
              rawAmount,
              tokenAddress,
              tokenInfo.decimals,
            )

            this.emit("status", QueueStatus.CONSTRUCTING, TransactionProgress.CONSTRUCTING)

            let sendTx

            // All valid pairs -> corresponding token method name
            const METHOD_BY_PAIR = {
              "public-public": "transfer_public_to_public",
              "private-private": "transfer_private_to_private",
              "private-public": "transfer_private_to_public",
              "public-private": "transfer_public_to_private",
            } as const

            type MethodName = (typeof METHOD_BY_PAIR)[keyof typeof METHOD_BY_PAIR]
            type PairKey = keyof typeof METHOD_BY_PAIR

            const pair = `${sourceView}-${destinationView}` as PairKey

            const methodName: MethodName | undefined = METHOD_BY_PAIR[pair]
            if (!methodName) throw new Error(`Unhandled case: ${pair}`)

            console.log(
              `send: ${methodName} `,
              "token:",
              tokenAddress.toString(),
              "from:",
              userAccount.getAddress().toString(),
              "to:",
              recipient.toString(),
              "amount:",
              rawAmount.toString(),
              "(human readable:",
              humanReadableAmount,
              ")",
            )

            // All four methods share the same signature, so this is safe:
            sendTx = tokenInstance.methods[methodName](
              userAccount.getAddress(),
              recipient,
              rawAmount,
              0, // nonce
            ).send(options)

            this.emit(
              "status",
              QueueStatus.PROVING_AND_SENDING,
              TransactionProgress.PROVING_AND_SENDING,
            )

            const txHash = (await sendTx.getTxHash()).toString()

            return {
              tx: sendTx,
              txHash,
              amount: rawAmount,
              humanReadableAmount,
              recipient,
            }
          } catch (error: unknown) {
            console.error("Error initializing send transaction:", error)
            this.emit("status", QueueStatus.FAILED, TransactionProgress.FAILED, undefined)
            throw error
          }
        },
        // Wait for transaction completion
        async ({ tx, txHash, amount, humanReadableAmount, recipient }) => {
          try {
            // Mining step
            this.emit("status", QueueStatus.MINING, TransactionProgress.MINING)

            const receipt = await tx.wait({
              timeout: TESTNET_TIMEOUT,
            })

            this.emit("status", QueueStatus.SUCCESS, TransactionProgress.SUCCESS, txHash)

            return {
              txHash,
              receipt,
              amount,
              humanReadableAmount,
              recipient: recipient.toString(),
            }
          } catch (error) {
            console.error("Send transaction failed during wait:", error)
            this.emit("status", QueueStatus.FAILED, TransactionProgress.FAILED, txHash)
            throw new Error(error instanceof Error ? error.message : "Send transaction failed")
          }
        },
      )
    } catch (error) {
      console.error("Send transaction failed:", error)
      this.emit("status", QueueStatus.FAILED, TransactionProgress.FAILED, undefined)
      throw new Error(error instanceof Error ? error.message : "Send transaction failed")
    }
  }

  async mintToken(
    token: Token,
    amount: string,
    recipient: AztecAddress,
    isPublic: boolean,
    userAccount: Account = this.account,
  ): Promise<TokenTransactionResult> {
    if (amount === "0") {
      throw new Error("Mint amount cannot be zero")
    }

    console.log(
      "[tokenService.mintToken]...",
      "token: ",
      token,
      "from: ",
      userAccount.getAddress().toString(),
      "recipient: ",
      recipient.toString(),
      "amount: ",
      amount,
      "isPublic: ",
      isPublic,
    )

    this.emit("status", QueueStatus.INITIALIZING, TransactionProgress.INITIALIZING)

    try {
      const tokenAddress = AztecAddress.fromString(token.address)
      const options = await this.wallet.getDefaultPaymentOptions(userAccount.getAddress(), isPublic)

      if (isPublic) {
        return this.mintTokensPublic(tokenAddress, amount, recipient, userAccount, options)
      } else {
        return this.mintTokensPrivate(tokenAddress, amount, recipient, userAccount, options)
      }
    } catch (error) {
      console.error("Error minting tokens:", error)
      this.emit("status", QueueStatus.FAILED, TransactionProgress.FAILED, undefined)
      throw error
    }
  }

  /**
   * Mint tokens to a public address with proper decimal handling
   * @param userAccount The wallet to mint to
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
    userAccount: Account = this.account,
    options?: SendInteractionOptions,
    useRawAmount: boolean = false,
  ) {
    const tokenInstance: TokenContract = await this.getTokenInstanceFromAddress(tokenAddress)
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
            this.emit("status", QueueStatus.CONSTRUCTING, TransactionProgress.CONSTRUCTING)
            const call = tokenInstance
              .withWallet(this.wallet)
              .methods.mint_to_public(recipient, rawAmount)

            // Emit proving status
            this.emit(
              "status",
              QueueStatus.PROVING_AND_SENDING,
              TransactionProgress.PROVING_AND_SENDING,
            )

            const txResponse = call.send(options ?? { from: userAccount.getAddress() })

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
            this.emit("status", QueueStatus.FAILED, TransactionProgress.FAILED, undefined)
            throw error
          }
        },
        // Wait for transaction completion
        async ({ tx, txHash, amount, humanReadableAmount }) => {
          try {
            // Mining step
            this.emit("status", QueueStatus.MINING, TransactionProgress.MINING)

            const receipt = await tx.wait({
              timeout: TESTNET_TIMEOUT,
            })

            this.emit("status", QueueStatus.SUCCESS, TransactionProgress.SUCCESS, txHash)

            return {
              txHash,
              receipt,
              amount,
              humanReadableAmount,
            }
          } catch (error) {
            console.error("Token minting failed during wait:", error)
            this.emit("status", QueueStatus.FAILED, TransactionProgress.FAILED, txHash)
            throw new Error(error instanceof Error ? error.message : "Token minting failed")
          }
        },
      )
    } catch (error) {
      console.error("Token minting failed:", error)
      this.emit("status", QueueStatus.FAILED, TransactionProgress.FAILED, undefined)
      throw new Error(error instanceof Error ? error.message : "Token minting failed")
    }
  }

  /**
   * Mint tokens to a private address with proper decimal handling
   * @param userAccount The wallet to mint to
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
    userAccount: Account = this.account,
    options?: SendInteractionOptions,
    useRawAmount: boolean = false,
  ) {
    const tokenInstance: TokenContract = await this.getTokenInstanceFromAddress(tokenAddress)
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
          this.emit("status", QueueStatus.CONSTRUCTING, TransactionProgress.CONSTRUCTING)
          const call = tokenInstance.methods.mint_to_private(recipient, rawAmount)
          this.emit(
            "status",
            QueueStatus.PROVING_AND_SENDING,
            TransactionProgress.PROVING_AND_SENDING,
          )
          const txResponse = call.send(options ?? { from: userAccount.getAddress() })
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
          this.emit("status", QueueStatus.MINING, TransactionProgress.MINING)
          const receipt = await tx.wait({
            timeout: TESTNET_TIMEOUT,
          })
          this.emit("status", QueueStatus.SUCCESS, TransactionProgress.SUCCESS, txHash)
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

  private async getTokenInstanceFromAddress(address: AztecAddress) {
    await this.ensureContractsRegistered()
    const artifact = await this.contractService.getArtifactForAddress(address)
    if (!artifact) {
      throw new Error("Artifact not found")
    }
    return await this.contractService.getContractWithArtifactAndAddress(
      address,
      this.wallet,
      artifact,
    )
  }

  public async fetchTokenInformation(token: Token | string) {
    if (!this.wallet || !this.account) {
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

    // Execute all calls in parallel
    const [decodedName, decodedSymbol, parsedDecimals] = await Promise.all([
      this.getTokenName(tokenAddress),
      this.getTokenSymbol(tokenAddress),
      this.getTokenDecimals(tokenAddress),
    ])

    console.log(
      "tokenName: ",
      decodedName,
      "tokenSymbol: ",
      decodedSymbol,
      "tokenDecimals: ",
      parsedDecimals,
    )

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

    // For AccountWallet, use simulatePublicCall
    const tokenNameFunctionSignature = "name()"
    const tokenNameFr = await simulatePublicCall(
      this.wallet,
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
  }

  /**
   * Helper method to get token symbol
   */
  private async getTokenSymbol(tokenAddress: AztecAddress): Promise<string> {
    const artifact = await this.contractService.getArtifactForAddress(tokenAddress)

    const tokenSymbolFunctionSignature = "symbol()"
    const tokenSymbolFr = await simulatePublicCall(
      this.wallet,
      artifact,
      tokenSymbolFunctionSignature,
      tokenAddress,
      [],
    )

    if (!tokenSymbolFr || !tokenSymbolFr[0] || !tokenSymbolFr[0][0]) {
      throw new Error("Failed to get token symbol")
    }
    const pretokenSymbol = tokenSymbolFr[0][0]
    const tokenSymbol = readFieldCompressedString(pretokenSymbol as Fr)
    // Convert hex encoded string to normal characters if it's a hex string
    return tokenSymbol
  }

  /**
   * Helper method to get token decimals
   */
  private async getTokenDecimals(tokenAddress: AztecAddress): Promise<number> {
    const artifact = await this.contractService.getArtifactForAddress(tokenAddress)

    const tokenDecimalsFunctionSignature = "decimals()"
    const tokenDecimalsFr = await simulatePublicCall(
      this.wallet,
      artifact,
      tokenDecimalsFunctionSignature,
      tokenAddress,
      [],
    )
    if (!tokenDecimalsFr) throw new Error("Failed to get token decimals")
    const tokenDecimals = tokenDecimalsFr.toString()
    return parseInt(tokenDecimals)
  }

  public async getBalances(
    tokens: Token[],
    account?: ObsidionAccount | Account,
    onlyPrivateOrPublic?: Visibility,
  ): Promise<Balances | undefined> {
    await this.ensureContractsRegistered()
    account = account ?? this.account

    console.log(
      "[tokenService.getBalances]...",
      "account: ",
      account.getAddress().toString(),
      "tokens: ",
      tokens,
    )
    const balances: Balances = {}

    try {
      // Create an array of promises for all token balance fetches
      const balancePromises = tokens.map(async (token) => {
        const tokenAddress = AztecAddress.fromString(token.address)

        // Fetch private and public balances concurrently
        const [privateBalanceResult, publicBalanceResult] = await Promise.all([
          // Private balance
          (async () => {
            if (onlyPrivateOrPublic === Visibility.PUBLIC) {
              return 0
            }
            try {
              const rawPrivateBalance = await this.getPrivateBalance(
                tokenAddress,
                account.getAddress(),
              )
              return Number(formatUnits(rawPrivateBalance, token.decimals))
            } catch (error) {
              console.error(`Error fetching private balance for token ${token.address}:`, error)
              return 0
            }
          })(),

          // Public balance
          (async () => {
            if (onlyPrivateOrPublic === Visibility.PRIVATE) {
              return 0
            }
            try {
              const rawPublicBalance = await this.getPublicBalance(
                tokenAddress,
                account.getAddress(),
              )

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

  /**
   * Get a raw public balance for a specific token and address
   * @param tokenAddress The token contract address
   * @param userAddress The user address to check the balance for
   * @returns The raw public balance as a bigint
   */
  public async getPublicBalance(
    tokenAddress: AztecAddress,
    userAddress: AztecAddress,
    userAccount: ObsidionAccount | Account = this.account,
  ): Promise<bigint> {
    try {
      const tokenInstance: TokenContract = await this.getTokenInstanceFromAddress(tokenAddress)
      if (!tokenInstance) {
        throw new Error("Token instance not found")
      }

      // For regular AccountWallet, use contract instance directly
      const rawPublicBalance = await tokenInstance.methods.balance_of_public(userAddress).simulate({
        from: userAccount.getAddress(),
      })
      return BigInt(rawPublicBalance.toString())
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
    userAccount: ObsidionAccount | Account = this.account,
  ): Promise<bigint> {
    try {
      const tokenInstance: TokenContract = await this.getTokenInstanceFromAddress(tokenAddress)
      if (!tokenInstance) {
        throw new Error("Token instance not found")
      }

      try {
        // Different token contracts might use different method names
        let method = "balance_of_private"

        // Check if the method exists, if not try the alternate method name
        // if (!tokenInstance.methods[method]) {
        //   method = "private_balance_of"
        // }

        // const rawPrivateBalance = await tokenInstance.methods[method](userAddress).simulate({
        //   from: userAccount.getAddress(),
        // })
        const rawPrivateBalance = await tokenInstance.methods
          .balance_of_private(userAddress)
          .simulate({
            from: userAccount.getAddress(),
          })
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
    await this.ensureContractsRegistered()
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
    _options?: SendInteractionOptions,
    userAccount: ObsidionAccount | Account = this.account,
  ) {
    console.log("[dripToken] ═══════════════════════════════════════════")
    console.log("[dripToken] Starting dripToken...")
    console.log("[dripToken] token:", JSON.stringify(token))
    console.log("[dripToken] amount (string):", amount, "type:", typeof amount)
    console.log("[dripToken] isPublic:", isPublic)
    console.log("[dripToken] _options provided:", !!_options)
    console.log("[dripToken] userAccount address:", userAccount.getAddress().toString())

    await this.ensureContractsRegistered()

    if (amount === "0") {
      throw new Error("Drip amount cannot be zero")
    }

    const tokenAddress = AztecAddress.fromString(token.address)
    console.log("[dripToken] tokenAddress:", tokenAddress.toString())

    const dripperContract: DripperContract = (await this.contractService.getContract(
      DEFAULT_CONTRACTS.tokenDripper,
      this.wallet,
    )) as DripperContract
    console.log("[dripToken] dripperContract address:", dripperContract.address.toString())

    // Get the token decimals for parsing the amount
    const tokenInfo = await this.fetchTokenInformation(token)
    console.log("[dripToken] tokenInfo:", JSON.stringify(tokenInfo))

    this.emit("status", QueueStatus.INITIALIZING, TransactionProgress.INITIALIZING)
    // Parse the amount to raw token units if needed
    console.log("[dripToken] Calling parseAmount with:", amount, tokenInfo.decimals)
    const rawAmount = await this.parseAmount(amount, tokenAddress, tokenInfo.decimals)
    console.log("[dripToken] rawAmount:", rawAmount?.toString?.() ?? "NO_TOSTRING")
    console.log("[dripToken] rawAmount type:", typeof rawAmount)
    console.log("[dripToken] rawAmount === undefined:", rawAmount === undefined)
    console.log("[dripToken] rawAmount === null:", rawAmount === null)

    try {
      return createAsyncTransaction(
        async () => {
          console.log("[dripToken] Inside createAsyncTransaction callback...")
          this.emit("status", QueueStatus.CONSTRUCTING, TransactionProgress.CONSTRUCTING)

          console.log("[dripToken] Getting payment options...")
          const options =
            _options ??
            (await this.wallet.getDefaultPaymentOptions(userAccount.getAddress(), false))

          console.log("[dripToken] ═══ OPTIONS DEBUG ═══")
          console.log("[dripToken] options.from:", options.from?.toString?.() ?? "undefined")
          console.log("[dripToken] options.from type:", typeof options.from)
          console.log("[dripToken] options.fee:", !!options.fee)

          if (options.fee) {
            console.log("[dripToken] options.fee.paymentMethod:", !!options.fee.paymentMethod)
            console.log("[dripToken] options.fee.gasSettings:", !!options.fee.gasSettings)

            if (options.fee.gasSettings) {
              const gs = options.fee.gasSettings
              console.log("[dripToken] gasSettings.gasLimits:", JSON.stringify(gs.gasLimits))
              console.log(
                "[dripToken] gasSettings.teardownGasLimits:",
                JSON.stringify(gs.teardownGasLimits),
              )

              // Deep inspect maxFeesPerGas
              if (gs.maxFeesPerGas) {
                const mfpg = gs.maxFeesPerGas
                console.log(
                  "[dripToken] maxFeesPerGas.feePerDaGas:",
                  mfpg.feePerDaGas?.toString?.() ?? "NO_TOSTRING",
                )
                console.log("[dripToken] maxFeesPerGas.feePerDaGas type:", typeof mfpg.feePerDaGas)
                console.log(
                  "[dripToken] maxFeesPerGas.feePerDaGas === undefined:",
                  mfpg.feePerDaGas === undefined,
                )
                console.log(
                  "[dripToken] maxFeesPerGas.feePerL2Gas:",
                  mfpg.feePerL2Gas?.toString?.() ?? "NO_TOSTRING",
                )
                console.log("[dripToken] maxFeesPerGas.feePerL2Gas type:", typeof mfpg.feePerL2Gas)
                console.log(
                  "[dripToken] maxFeesPerGas.feePerL2Gas === undefined:",
                  mfpg.feePerL2Gas === undefined,
                )
              } else {
                console.log("[dripToken] maxFeesPerGas is undefined/null!")
              }
            }
          }
          console.log("[dripToken] ═══ END OPTIONS DEBUG ═══")

          console.log("[dripToken] tokenAddress for drip:", tokenAddress.toString())
          console.log("[dripToken] rawAmount for drip:", rawAmount?.toString?.() ?? "NO_TOSTRING")
          console.log("[dripToken] rawAmount type for drip:", typeof rawAmount)

          this.emit(
            "status",
            QueueStatus.PROVING_AND_SENDING,
            TransactionProgress.PROVING_AND_SENDING,
          )

          console.log("[dripToken] About to call drip method, isPublic:", isPublic)
          let dripTx
          try {
            if (isPublic) {
              console.log("[dripToken] Calling drip_to_public...")
              dripTx = dripperContract.methods.drip_to_public(tokenAddress, rawAmount).send(options)
            } else {
              console.log("[dripToken] Calling drip_to_private...")
              dripTx = dripperContract.methods
                .drip_to_private(tokenAddress, rawAmount)
                .send(options)
            }
            console.log("[dripToken] drip method.send() returned, getting txHash...")
          } catch (sendError: any) {
            console.error("[dripToken] ERROR in .send():", sendError?.message ?? sendError)
            console.error("[dripToken] ERROR stack:", sendError?.stack)
            throw sendError
          }

          const txHash = (await dripTx.getTxHash()).toString()
          console.log("[dripToken] txHash:", txHash)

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
          console.log("[dripToken] Waiting for tx to be mined...")
          this.emit("status", QueueStatus.MINING, TransactionProgress.MINING)
          await tx.wait({
            timeout: TESTNET_TIMEOUT,
          })
          console.log("[dripToken] Tx mined successfully!")
          this.emit("status", QueueStatus.SUCCESS, TransactionProgress.SUCCESS, txHash)
          return { txHash }
        },
      )
    } catch (error: any) {
      console.error("[dripToken] ERROR in createAsyncTransaction:", error?.message ?? error)
      console.error("[dripToken] ERROR stack:", error?.stack)
      this.emit("status", QueueStatus.FAILED, TransactionProgress.FAILED, undefined)
      throw error
    }
  }
}
