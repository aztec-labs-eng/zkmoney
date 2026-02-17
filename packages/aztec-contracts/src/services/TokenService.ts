import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Contract } from "@aztec/aztec.js/contracts"
import { Fr } from "@aztec/aztec.js/fields"
import { readFieldCompressedString } from "@aztec/aztec.js/utils"
import { Account, BaseAccount } from "@aztec/aztec.js/account"
import { formatUnits, parseUnits } from "viem"
import { TESTNET_TIMEOUT, EMAIL_REGISTRY_URL, Visibility } from "../utils/index.js"
import { MethodOptions, ServiceBase } from "./ServiceBase.js"
import { ContractName, ContractService, DEFAULT_CONTRACTS } from "./contractService/index.js"
import { DripperContract, TokenContract } from "../artifacts/index.js"
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { PayLinkAsset } from "./paylink/types.js"
import { AuthWitness } from "@aztec/aztec.js/authorization"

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

export class TokenService extends ServiceBase {
  // ============================================================
  // STATIC PROPERTIES
  // ============================================================

  /** Static map to deduplicate contract registrations across all TokenService instances */
  private static registrationPromises: Map<ContractName, Promise<void>> = new Map()

  /** Contracts that TokenService needs to register (using string literals to avoid circular dependency) */
  private static readonly REQUIRED_CONTRACTS: ContractName[] = [
    "DAI",
    "USDC",
    "WETH",
    "tokenDripper",
  ]

  // ============================================================
  // INSTANCE PROPERTIES
  // ============================================================

  private contractService: ContractService = ContractService.getInstance()

  /** In-memory cache for token information keyed by address string */
  private tokenInfoCache: Map<string, Token> = new Map()

  /** In-memory cache for TokenContract instances keyed by address string */
  private tokenContractCache: Map<string, TokenContract> = new Map()

  // ============================================================
  // CONSTRUCTOR
  // ============================================================

  private constructor(wallet: ObsidionWallet, public account: Account) {
    super(wallet)
    this.registerContracts()
  }

  // ============================================================
  // STATIC FACTORY
  // ============================================================

  /**
   * Static factory method to create a TokenService instance with proper async initialization
   * @param wallet ObsidionWallet instance
   * @param account Account instance
   * @returns Promise<TokenService> - Fully initialized TokenService instance
   */
  public static async create(wallet: ObsidionWallet, account: Account): Promise<TokenService> {
    const holderAccount = (await wallet.getAccounts()).some((acc) =>
      acc.item.equals(account.getAddress()),
    )

    if (!holderAccount) {
      throw new Error("Account not found in wallet")
    }

    return new TokenService(wallet, account)
  }

  // ============================================================
  // PUBLIC LIFECYCLE / SETUP
  // ============================================================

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
   * Clear cached contract instances (call when ContractService is reset or network changes)
   */
  public clearContractCache(): void {
    this.tokenContractCache.clear()
    this.tokenInfoCache.clear()
  }

  // ============================================================
  // PUBLIC QUERY OPERATIONS
  // ============================================================

  public async getBalances(
    tokens: AztecAddress[],
    account?: Account,
    onlyPrivateOrPublic?: Visibility,
  ): Promise<Balances> {
    await this.ensureContractsRegistered()
    account = account ?? this.account

    const balancePromises = tokens.map(async (token) => {
      const tokenAddress = token

      const tokenInfo = await this.fetchTokenInformation(tokenAddress)

      const [privateBalance, publicBalance] = await Promise.all([
        onlyPrivateOrPublic === Visibility.PUBLIC
          ? 0
          : this.getPrivateBalance(tokenAddress, account.getAddress())
              .then((raw) => Number(formatUnits(raw, tokenInfo.decimals)))
              .catch((err) => {
                console.warn(`getPrivateBalance fetch failed: ${err.message}`)
                return 0
              }),
        onlyPrivateOrPublic === Visibility.PRIVATE
          ? 0
          : this.getPublicBalance(tokenAddress, account.getAddress())
              .then((raw) => Number(formatUnits(raw, tokenInfo.decimals)))
              .catch((err) => {
                console.warn(`getPublicBalance fetch failed: ${err.message}`)
                return 0
              }),
      ])

      return { address: tokenAddress.toString(), privateBalance, publicBalance }
    })

    const results = await Promise.all(balancePromises)

    return Object.fromEntries(
      results.map((r) => [
        r.address,
        { privateBalance: r.privateBalance, publicBalance: r.publicBalance },
      ]),
    )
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
    userAccount: Account = this.account,
  ): Promise<bigint> {
    const tokenContract = await this.getTokenContract(tokenAddress)
    try {
      const call = await tokenContract.methods.balance_of_public(userAddress).getFunctionCall()
      const balance = await this.wallet.simulatePublicCall(call, "bigint")
      console.log("rawPublicBalance: ", balance)
      return balance
    } catch (e) {
      console.log("simulatePublicCall failed, falling back to contract instance method: ", e)
      // Fallback: slightly slower, but more reliable

      const rawPublicBalance = await tokenContract.methods.balance_of_public(userAddress).simulate({
        from: userAccount.getAddress(),
      })
      return BigInt(rawPublicBalance.toString())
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
    userAccount: Account = this.account,
  ): Promise<bigint> {
    console.log("getPrivateBalance...")
    try {
      const tokenContract = await this.getTokenContract(tokenAddress)
      const rawPrivateBalance = await tokenContract.methods
        .balance_of_private(userAddress)
        .simulate({
          from: userAccount.getAddress(),
        })
      return BigInt(rawPrivateBalance.toString())
    } catch (error) {
      throw new Error(`Failed to get private balance for ${tokenAddress}: ${error}`)
    }
  }

  /**
   * Fetches token information from the contract and caches it
   * @param tokenAddress The token address (AztecAddress or string)
   * @returns Token information including address, name, symbol, and decimals
   */
  public async fetchTokenInformation(tokenAddress: AztecAddress | string): Promise<Token> {
    if (!this.wallet || !this.account) {
      throw new Error("PXE or Aztec Node or Obsidion Account not initialized")
    }

    const address =
      typeof tokenAddress === "string" ? AztecAddress.fromString(tokenAddress) : tokenAddress
    const addressStr = address.toString()

    // Check cache first
    const cached = this.tokenInfoCache.get(addressStr)
    if (cached) {
      return cached
    }

    // Execute all calls in parallel
    const [decodedName, decodedSymbol, parsedDecimals] = await Promise.all([
      this.getTokenName(address),
      this.getTokenSymbol(address),
      this.getTokenDecimals(address),
    ])

    const tokenInfo: Token = {
      address: addressStr,
      name: decodedName,
      symbol: decodedSymbol,
      decimals: parsedDecimals,
    }

    // Cache the result
    this.tokenInfoCache.set(addressStr, tokenInfo)

    return tokenInfo
  }

  //do not think this is needed here, can probs remove
  public async getTokenPrice(symbol: string[] = ["weth"]) {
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
  }

  // ============================================================
  // PUBLIC WRITE OPERATIONS
  // ============================================================

  /**
   * Send tokens from one address to another with various privacy options
   * @param tokenAddress The token contract address
   * @param recipient The recipient address
   * @param amount The amount to send (will be parsed according to token decimals)
   * @param sourceView Whether the source is "public" or "private"
   * @param destinationView Whether the destination is "public" or "private"
   * @param options Method options including sendOptions, profile flag, userAccount, and useRawAmount
   * @returns Async transaction with transaction hash
   */
  public async sendToken(
    tokenAddress: AztecAddress,
    recipient: AztecAddress,
    amount: string,
    sourceView: Visibility,
    destinationView: Visibility,
    options?: MethodOptions<{
      userAccount?: Account
      useRawAmount?: boolean
    }>,
  ) {
    this.assertPositiveAmount(amount, "Send")
    this.emitInit()

    const userAccount = options?.userAccount ?? this.account
    const useRawAmount = options?.useRawAmount ?? false

    const tokenContract = await this.getTokenContract(tokenAddress)
    const tokenInfo = await this.fetchTokenInformation(tokenAddress)

    const rawAmount = useRawAmount
      ? BigInt(amount)
      : await this.parseAmount(amount, tokenAddress, tokenInfo.decimals)

    const sendOptions = await this.getSendOptions(userAccount.getAddress(), options)

    const humanReadableAmount = await this.formatAmount(rawAmount, tokenAddress, tokenInfo.decimals)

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

    const initFn = async () => {
      const interaction = tokenContract.methods[methodName](
        userAccount.getAddress(),
        recipient,
        rawAmount,
        0, // nonce
      )

      return { interaction, amount: rawAmount, humanReadableAmount, recipient }
    }

    const buildResult = ({
      txHash,
      receipt,
      amount,
      humanReadableAmount,
      recipient,
    }: {
      txHash: string
      receipt: unknown
      amount: bigint
      humanReadableAmount: string
      recipient: AztecAddress
    }) => ({
      txHash,
      receipt,
      amount,
      humanReadableAmount,
      recipient: recipient.toString(),
    })

    return this.sendAndWait(initFn, buildResult, {
      sendOptions,
      profile: options?.profile,
    })
  }

  /**
   * Mint tokens to a recipient address with visibility option
   * @param tokenAddress The token contract address
   * @param recipient The recipient address
   * @param amount The amount to mint (human readable)
   * @param destinationView Whether the destination is "public" or "private"
   * @param options Method options including sendOptions, profile flag, userAccount, and useRawAmount
   * @returns Async transaction with transaction hash
   */
  public async mintToken(
    tokenAddress: AztecAddress,
    recipient: AztecAddress,
    amount: string,
    destinationView: Visibility,
    options?: MethodOptions<{
      userAccount?: Account
      useRawAmount?: boolean
    }>,
  ) {
    this.assertPositiveAmount(amount, "Mint")
    this.emitInit()

    const userAccount = options?.userAccount ?? this.account
    const useRawAmount = options?.useRawAmount ?? false

    const tokenContract = await this.getTokenContract(tokenAddress)
    const tokenInfo = await this.fetchTokenInformation(tokenAddress)

    const rawAmount = useRawAmount
      ? BigInt(amount)
      : await this.parseAmount(amount, tokenAddress, tokenInfo.decimals)

    const humanReadableAmount = await this.formatAmount(rawAmount, tokenAddress, tokenInfo.decimals)

    const sendOptions = await this.getSendOptions(userAccount.getAddress(), options)

    const methodName = destinationView === Visibility.PUBLIC ? "mint_to_public" : "mint_to_private"

    const initFn = async () => {
      const interaction = tokenContract.methods[methodName](recipient, rawAmount)
      return { interaction, amount: rawAmount, humanReadableAmount, recipient }
    }

    const buildResult = ({
      txHash,
      receipt,
      amount,
      humanReadableAmount,
      recipient,
    }: {
      txHash: string
      receipt: unknown
      amount: bigint
      humanReadableAmount: string
      recipient: AztecAddress
    }) => ({
      txHash,
      receipt,
      amount,
      humanReadableAmount,
      recipient: recipient.toString(),
    })

    return this.sendAndWait(initFn, buildResult, {
      sendOptions,
      profile: options?.profile,
    })
  }

  /**
   * Drip tokens from the dripper contract to the current account
   * @param tokenAddress The token contract address
   * @param amount The amount to drip (human readable)
   * @param destinationView Whether the destination is "public" or "private"
   * @param options Method options including sendOptions, profile flag, and userAccount
   * @returns Async transaction with transaction hash
   */
  public async dripToken(
    tokenAddress: AztecAddress,
    amount: string,
    destinationView: Visibility,
    options?: MethodOptions<{
      userAccount?: Account
    }>,
  ) {
    await this.ensureContractsRegistered()
    this.assertPositiveAmount(amount, "Drip")

    const userAccount = options?.userAccount ?? this.account

    const dripperContract: DripperContract = (await this.contractService.getContract(
      DEFAULT_CONTRACTS.tokenDripper,
      this.wallet,
    )) as DripperContract

    const tokenInfo = await this.fetchTokenInformation(tokenAddress)
    const rawAmount = await this.parseAmount(amount, tokenAddress, tokenInfo.decimals)
    const sendOptions = await this.getSendOptions(userAccount.getAddress(), options)

    this.emitInit()

    const initFn = async () => {
      const methodName =
        destinationView === Visibility.PUBLIC ? "drip_to_public" : "drip_to_private"
      const interaction = dripperContract.methods[methodName](tokenAddress, rawAmount)
      return { interaction }
    }

    const buildResult = ({ txHash }: { txHash: string }) => ({ txHash })

    return this.sendAndWait(initFn, buildResult, {
      sendOptions,
      profile: options?.profile,
    })
  }

  // ============================================================
  // PUBLIC DEPLOY OPERATIONS
  // ============================================================

  /**
   * Deploys a new instance of the Token contract
   * @param name The name of the token
   * @param symbol The symbol of the token
   * @param decimals The number of decimals of the token
   * @param options Method options including sendOptions, profile flag, minter, and deployerAccount
   * @returns The deployed token contract
   */
  public async deployToken(
    name: string,
    symbol: string,
    decimals: number,
    options?: MethodOptions<{
      minter?: AztecAddress
      deployerAccount?: BaseAccount
    }>,
  ): Promise<TokenContract> {
    await this.ensureContractsRegistered()

    const deployerAccount = options?.deployerAccount ?? this.account
    const minter =
      options?.minter ??
      (await this.contractService.getContractAddress(DEFAULT_CONTRACTS.tokenDripper))
    const tokenArtifact = await this.contractService.getArtifactForContract(symbol as ContractName)

    const sendOptions = await this.getSendOptions(deployerAccount.getAddress(), options)

    const deployMethod = Contract.deploy(
      this.wallet,
      tokenArtifact,
      [name, symbol, decimals, minter, deployerAccount.getAddress()],
      "constructor_with_minter",
    )

    // Profile if requested
    if (options?.profile) {
      await this.profileInteraction(deployMethod, { from: deployerAccount.getAddress() })
    }

    const deploy = await deployMethod
      .send({
        contractAddressSalt: Fr.random(),
        universalDeploy: true,
        ...sendOptions,
      })
      .wait({
        timeout: TESTNET_TIMEOUT,
      })

    await this.contractService.setContractAddress(symbol as ContractName, deploy.contract.address)

    return deploy.contract as TokenContract
  }

  /**
   * Deploys a new instance of the Dripper contract
   * @param options Method options including sendOptions, profile flag, and deployerAccount
   * @returns The deployed dripper contract
   */
  public async deployDripper(
    options?: MethodOptions<{
      deployerAccount?: BaseAccount
    }>,
  ): Promise<DripperContract> {
    await this.ensureContractsRegistered()

    const deployerAccount = options?.deployerAccount ?? this.account

    const dripperArtifact = await this.contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.tokenDripper,
    )

    const sendOptions = await this.getSendOptions(deployerAccount.getAddress(), options)

    const deployMethod = DripperContract.deploy(this.wallet, dripperArtifact)

    // Profile if requested
    if (options?.profile) {
      await this.profileInteraction(deployMethod, { from: deployerAccount.getAddress() })
    }

    const dripper = await deployMethod
      .send({
        ...sendOptions,
        contractAddressSalt: Fr.random(),
        universalDeploy: true,
      })
      .wait({ timeout: TESTNET_TIMEOUT })

    await this.contractService.setContractAddress(
      DEFAULT_CONTRACTS.tokenDripper,
      dripper.contract.address,
    )

    return dripper.contract as DripperContract
  }

  // ============================================================
  // PUBLIC UTILITIES
  // ============================================================

  /**
   * Convert a human-readable amount to the raw token amount based on decimals
   * Uses cached token info when available, otherwise fetches from contract
   * @param amount The human-readable amount as a string
   * @param tokenAddress The token contract address
   * @param decimals The token's decimal places (optional - uses cache or fetches if not provided)
   * @returns The parsed raw amount as a bigint
   */
  public async parseAmount(
    amount: string | number,
    tokenAddress: AztecAddress,
    decimals?: number,
  ): Promise<bigint> {
    if (decimals === undefined) {
      const cached = this.tokenInfoCache.get(tokenAddress.toString())
      if (cached) {
        decimals = cached.decimals
      } else {
        const tokenInfo = await this.fetchTokenInformation(tokenAddress)
        decimals = tokenInfo.decimals
      }
    }

    try {
      return parseUnits(amount.toString(), decimals)
    } catch {
      throw new Error(`Invalid amount format: ${amount}`)
    }
  }

  /**
   * Format a raw token amount to a human-readable string with proper decimals
   * Uses cached token info when available, otherwise fetches from contract
   * @param amount The raw token amount (bigint or number)
   * @param tokenAddress The token contract address
   * @param decimals The token's decimal places (optional - uses cache or fetches if not provided)
   * @returns The formatted amount as a string
   */
  public async formatAmount(
    amount: bigint | number,
    tokenAddress: AztecAddress,
    decimals?: number,
  ): Promise<string> {
    if (decimals === undefined) {
      const cached = this.tokenInfoCache.get(tokenAddress.toString())
      if (cached) {
        decimals = cached.decimals
      } else {
        const tokenInfo = await this.fetchTokenInformation(tokenAddress)
        decimals = tokenInfo.decimals
      }
    }

    try {
      return formatUnits(BigInt(amount), decimals)
    } catch {
      throw new Error(`Invalid amount format: ${amount}`)
    }
  }

  // ============================================================
  // PRIVATE HELPERS
  // ============================================================

  /**
   * Register all required contracts using static map to deduplicate
   */
  private registerContracts(): void {
    for (const contractName of TokenService.REQUIRED_CONTRACTS) {
      if (TokenService.registrationPromises.has(contractName)) {
        continue
      }

      const promise = this.contractService.registerContractWithName(contractName).catch((error) => {
        console.error(`Error registering contract ${contractName}:`, error)
        TokenService.registrationPromises.delete(contractName)
      })

      TokenService.registrationPromises.set(contractName, promise)
    }
  }

  /**
   * Ensures all required contract registrations are complete before proceeding
   */
  private async ensureContractsRegistered(): Promise<void> {
    const promises = TokenService.REQUIRED_CONTRACTS.map((contractName) =>
      TokenService.registrationPromises.get(contractName),
    ).filter((p): p is Promise<void> => p !== undefined)

    if (promises.length > 0) {
      await Promise.all(promises)
    }
  }

  /**
   * Assert that the amount is positive (greater than zero)
   * @param amount The amount to validate
   * @param operation The operation name for error messaging
   */
  private assertPositiveAmount(amount: string | number | bigint, operation: string): void {
    const numAmount = typeof amount === "bigint" ? amount : BigInt(amount)
    if (numAmount <= 0n) {
      throw new Error(`${operation} amount must be greater than zero`)
    }
  }

  private async getTokenContract(address: AztecAddress): Promise<TokenContract> {
    const addressStr = address.toString()

    const cached = this.tokenContractCache.get(addressStr)
    if (cached) {
      return cached
    }

    await this.ensureContractsRegistered()
    const artifact = await this.contractService.getArtifactForAddress(address)
    const tokenContract = (await this.contractService.getContractWithArtifactAndAddress(
      address,
      this.wallet,
      artifact,
    )) as TokenContract

    this.tokenContractCache.set(addressStr, tokenContract)
    return tokenContract
  }

  private async getTokenName(tokenAddress: AztecAddress): Promise<string> {
    const tokenContract = await this.getTokenContract(tokenAddress)
    const call = await tokenContract.methods.name().getFunctionCall()
    const tokenNameFr = await this.wallet.simulatePublicCall(call)
    if (!tokenNameFr) throw new Error("Failed to get token name")
    return readFieldCompressedString(tokenNameFr)
  }

  private async getTokenSymbol(tokenAddress: AztecAddress): Promise<string> {
    const tokenContract = await this.getTokenContract(tokenAddress)
    const call = await tokenContract.methods.symbol().getFunctionCall()
    const tokenSymbolFr = await this.wallet.simulatePublicCall(call)
    if (!tokenSymbolFr) throw new Error("Failed to get token symbol")
    return readFieldCompressedString(tokenSymbolFr)
  }

  private async getTokenDecimals(tokenAddress: AztecAddress): Promise<number> {
    const tokenContract = await this.getTokenContract(tokenAddress)
    const call = await tokenContract.methods.decimals().getFunctionCall()
    const decimals = await this.wallet.simulatePublicCall(call, "bigint")
    return Number(decimals)
  }

  // PAYLINK CONSTRUCTION HELPERS
  // ============================================================

  // This is the Authwit that is needed for the constructor call of the
  // payment escrow contract

  public async constructTransferCallAuthwit(
    asset: PayLinkAsset,
    amount: bigint,
    sender: AztecAddress,
    contractAddress: AztecAddress,
    tokenAddress?: AztecAddress,
  ): Promise<AuthWitness> {
    // TODO: We probs should be able to have a type for this where we dont have to cast it
    const artifact = await this.contractService.getArtifactForContract(asset.symbol as ContractName)

    const token = tokenAddress ?? AztecAddress.fromString(asset.address)

    const tokenInstance = await this.contractService.getContractWithArtifactAndAddress(
      token,
      this.wallet,
      artifact,
    )

    const transferCall = tokenInstance.methods.transfer_private_to_private(
      sender,
      contractAddress,
      amount,
      0,
    )

    const authwit = await this.wallet.createAuthWit(sender, {
      caller: contractAddress,
      call: await transferCall.getFunctionCall(),
    })

    return authwit
  }
}
