import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Contract } from "@aztec/aztec.js/contracts"
import { Fr } from "@aztec/foundation/fields"
import { SendInteractionOptions } from "@aztec/aztec.js/contracts"
import { readFieldCompressedString } from "@aztec/aztec.js/utils"
import { BaseAccount } from "@aztec/aztec.js/account"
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
import { ObsidionAccountWithSecretKey } from "../obsidion/ObsidionAccountWithSecretKey.js"
import { DripperContract, TokenContract } from "../artifacts/index.js"
import { AztecWallet } from "../wallet.js"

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

  private constructor(
    public wallet: AztecWallet,
    public account: ObsidionAccountWithSecretKey | BaseAccount,
  ) {
    super()
  }

  /**
   * Static factory method to create a TokenService instance with proper async initialization
   * @param wallet AztecWallet instance
   * @param account BaseAccount instance
   * @returns Promise<TokenService> - Fully initialized TokenService instance
   */
  public static async create(wallet: AztecWallet, account: BaseAccount): Promise<TokenService> {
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

  public async setAccount(account: BaseAccount) {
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
    deployerAccount: BaseAccount = this.account,
    options?: SendInteractionOptions,
  ): Promise<DripperContract> {
    await this.ensureContractsRegistered()

    console.log(
      "[TokenTransactionService.deployDripper]...",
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

      this.contractService.setContractAddress(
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
    deployerAccount: BaseAccount = this.account,
    options?: SendInteractionOptions,
  ): Promise<TokenContract> {
    await this.ensureContractsRegistered()

    console.log(
      "[TokenTransactionService.deployToken]...",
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
    userAccount: BaseAccount = this.account,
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

            // // Determine the appropriate method based on source and destination
            // if (sourceView === Visibility.PUBLIC && destinationView === Visibility.PUBLIC) {
            //   console.log(
            //     "send public to public:",
            //     userAccount.getAddress().toString(),
            //     "tokenAddress: ",
            //     tokenAddress.toString(),
            //     "recipient: ",
            //     recipient.toString(),
            //     "amount: ",
            //     rawAmount.toString(),
            //     "(human readable: ",
            //     humanReadableAmount,
            //     ")",
            //   )

            //   sendTx = tokenInstance
            //     .methods.transfer_public_to_public(
            //       userAccount.getAddress(),
            //       recipient,
            //       rawAmount,
            //       0, // nonce
            //     )
            //     .send(options)
            // } else if (
            //   sourceView === Visibility.PRIVATE &&
            //   destinationView === Visibility.PRIVATE
            // ) {
            //   console.log(
            //     "send private to private:",
            //     userAccount.getAddress().toString(),
            //     "tokenAddress: ",
            //     tokenAddress.toString(),
            //     "recipient: ",
            //     recipient.toString(),
            //     "amount: ",
            //     rawAmount.toString(),
            //     "(human readable: ",
            //     humanReadableAmount,
            //     ")",
            //   )

            //   sendTx = tokenInstance
            //     .methods.transfer_private_to_private(
            //       userAccount.getAddress(),
            //       recipient,
            //       rawAmount,
            //       0,
            //     )
            //     .send(options)
            // } else if (sourceView === Visibility.PRIVATE && destinationView === Visibility.PUBLIC) {
            //   console.log(
            //     "send private to public:",
            //     userAccount.getAddress().toString(),
            //     "tokenAddress: ",
            //     tokenAddress.toString(),
            //     "recipient: ",
            //     recipient.toString(),
            //     "amount: ",
            //     rawAmount.toString(),
            //     "(human readable: ",
            //     humanReadableAmount,
            //     ")",
            //   )

            //   sendTx = tokenInstance
            //     .methods.transfer_private_to_public(
            //       userAccount.getAddress(),
            //       recipient,
            //       rawAmount,
            //       0, // nonce
            //     )
            //     .send(options)
            // } else if (sourceView === Visibility.PUBLIC && destinationView === Visibility.PRIVATE) {
            //   console.log(
            //     "send public to private:",
            //     userAccount.getAddress().toString(),
            //     "tokenAddress: ",
            //     tokenAddress.toString(),
            //     "recipient: ",
            //     recipient.toString(),
            //     "amount: ",
            //     rawAmount.toString(),
            //     "(human readable: ",
            //     humanReadableAmount,
            //     ")",
            //   )

            //   sendTx = tokenInstance
            //     .methods.transfer_public_to_private(
            //       userAccount.getAddress(),
            //       recipient,
            //       rawAmount,
            //       0,
            //     )
            //     .send(options)
            // } else {
            //   throw new Error("Invalid source or destination view")
            // }
            //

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
    userAccount: BaseAccount = this.account,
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
    userAccount: BaseAccount = this.account,
    options?: SendInteractionOptions,
    useRawAmount: boolean = false,
  ) {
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
            this.emit("status", QueueStatus.CONSTRUCTING, TransactionProgress.CONSTRUCTING)
            const call = tokenInstance
              .withWallet(userAccount)
              .methods.mint_to_public(recipient, rawAmount)

            // Emit proving status
            this.emit(
              "status",
              QueueStatus.PROVING_AND_SENDING,
              TransactionProgress.PROVING_AND_SENDING,
            )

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
    userAccount: BaseAccount = this.account,
    options?: SendInteractionOptions,
    useRawAmount: boolean = false,
  ) {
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
          this.emit("status", QueueStatus.CONSTRUCTING, TransactionProgress.CONSTRUCTING)
          const call = tokenInstance.methods.mint_to_private(
            userAccount.getAddress(),
            recipient,
            rawAmount,
          )
          this.emit(
            "status",
            QueueStatus.PROVING_AND_SENDING,
            TransactionProgress.PROVING_AND_SENDING,
          )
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
    return this.contractService.getContractWithArtifactAndAddress(address, this.wallet, artifact)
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

    // Handle different wallet types
    if (this.account instanceof ObsidionAccountWithSecretKey) {
      // For AccountWallet, use simulatePublicCall
      const tokenNameFunctionSignature = "name()"
      const tokenNameFr = await simulatePublicCall(
        this.account,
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
      try {
        await this.contractService.registerContractWithAddress(tokenAddress)
      } catch (error) {
        console.error("Error registering token contract:", error)
      }

      // For regular AccountWallet, use contract instance
      const tokenInstance = await this.getTokenInstanceFromAddress(tokenAddress)
      if (!tokenInstance) {
        throw new Error("Token instance not found")
      }
      try {
        // Use contract methods directly
        const tokenNameFr = await tokenInstance.methods.name().simulate({
          from: this.account.getAddress(),
        })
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
    if (this.account instanceof ObsidionAccountWithSecretKey) {
      // For AccountWallet, use simulatePublicCall
      const tokenSymbolFunctionSignature = "symbol()"
      const tokenSymbolFr = await simulatePublicCall(
        this.account,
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
    } else {
      try {
        await this.contractService.registerContractWithAddress(tokenAddress)
      } catch (error) {
        console.error("Error registering token contract:", error)
      }

      // For regular AccountWallet, use contract instance
      const tokenInstance = await this.getTokenInstanceFromAddress(tokenAddress)
      if (!tokenInstance) {
        throw new Error("Token instance not found")
      }
      try {
        // Use contract methods directly
        const tokenSymbolFr = await tokenInstance.methods.symbol().simulate({
          from: this.account.getAddress(),
        })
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
    if (this.account instanceof ObsidionAccountWithSecretKey) {
      // For AccountWallet, use simulatePublicCall
      const tokenDecimalsFunctionSignature = "decimals()"
      const tokenDecimalsFr = await simulatePublicCall(
        this.account,
        artifact,
        tokenDecimalsFunctionSignature,
        tokenAddress,
        [],
      )
      if (!tokenDecimalsFr) throw new Error("Failed to get token decimals")
      const tokenDecimals = tokenDecimalsFr.toString()
      return parseInt(tokenDecimals)
    } else {
      try {
        await this.contractService.registerContractWithAddress(tokenAddress)
      } catch (error) {
        console.error("Error registering token contract:", error)
      }
      // For regular AccountWallet, use contract instance
      const tokenInstance = await this.getTokenInstanceFromAddress(tokenAddress)
      if (!tokenInstance) {
        throw new Error("Token instance not found")
      }
      try {
        // Use contract methods directly
        const tokenDecimals = await tokenInstance.methods.decimals().simulate({
          from: this.account.getAddress(),
        })
        return parseInt(tokenDecimals)
      } catch (error) {
        console.error("Error getting token decimals:", error)
        throw error
      }
    }
  }

  public async getBalances(
    tokens: Token[],
    account?: ObsidionAccountWithSecretKey | BaseAccount,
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
    userAccount: ObsidionAccountWithSecretKey | BaseAccount = this.account,
  ): Promise<bigint> {
    try {
      const tokenInstance = await this.getTokenInstanceFromAddress(tokenAddress)
      if (!tokenInstance) {
        throw new Error("Token instance not found")
      }

      // Check if the user wallet is AccountWallet or regular AccountWallet
      if (userAccount instanceof ObsidionAccountWithSecretKey) {
        // For AccountWallet, use simulatePublicCall
        const artifact = await this.contractService.getArtifactForAddress(tokenAddress)

        const args = [userAddress.toField()]
        const functionSignature = "balance_of_public((Field))"

        const rawPublicBalance = BigInt(
          (
            await simulatePublicCall(userAccount, artifact, functionSignature, tokenAddress, args)
          ).toString(),
        )

        console.log("rawPublicBalance in getPublicBalance: ", rawPublicBalance)
        return rawPublicBalance
      } else {
        // For regular AccountWallet, use contract instance directly
        const rawPublicBalance = await tokenInstance.methods
          .balance_of_public(userAddress)
          .simulate({
            from: userAccount.getAddress(),
          })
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
    userAccount: ObsidionAccountWithSecretKey | BaseAccount = this.account,
  ): Promise<bigint> {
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

        const rawPrivateBalance = await tokenInstance.methods[method](userAddress).simulate({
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
    userAccount: ObsidionAccountWithSecretKey | BaseAccount = this.account,
  ) {
    await this.ensureContractsRegistered()

    if (amount === "0") {
      throw new Error("Drip amount cannot be zero")
    }

    const tokenAddress = AztecAddress.fromString(token.address)

    const dripperContract = (await this.contractService.getContract(
      DEFAULT_CONTRACTS.tokenDripper,
      this.wallet,
    )) as DripperContract

    // Get the token decimals for parsing the amount
    const tokenInfo = await this.fetchTokenInformation(token)
    console.log("tokenInfo in dripToken: ", tokenInfo)

    this.emit("status", QueueStatus.INITIALIZING, TransactionProgress.INITIALIZING)
    // Parse the amount to raw token units if needed
    const rawAmount = await this.parseAmount(amount, tokenAddress, tokenInfo.decimals)
    console.log("rawAmount in dripToken: ", rawAmount)

    try {
      return createAsyncTransaction(
        async () => {
          this.emit("status", QueueStatus.CONSTRUCTING, TransactionProgress.CONSTRUCTING)

          const options = await this.wallet.getDefaultPaymentOptions(
            userAccount.getAddress(),
            false,
          )
          this.emit(
            "status",
            QueueStatus.PROVING_AND_SENDING,
            TransactionProgress.PROVING_AND_SENDING,
          )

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
          this.emit("status", QueueStatus.MINING, TransactionProgress.MINING)
          await tx.wait({
            timeout: TESTNET_TIMEOUT,
          })
          this.emit("status", QueueStatus.SUCCESS, TransactionProgress.SUCCESS, txHash)
          return { txHash }
        },
      )
    } catch (error: any) {
      console.error("Error dripping tokens:", error)
      this.emit("status", QueueStatus.FAILED, TransactionProgress.FAILED, undefined)
      throw error
    }
  }
}
