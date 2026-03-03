import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Contract } from "@aztec/aztec.js/contracts"
import { Fr } from "@aztec/aztec.js/fields"
import { readFieldCompressedString } from "@aztec/aztec.js/utils"
import { Account, AccountWithSecretKey, BaseAccount } from "@aztec/aztec.js/account"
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
    // "DAI",
    "USDC",
    // "WETH",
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
    // console.log(
    //   `[TokenService.getBalances] START tokens=${tokens.map((t) =>
    //     t.toString().slice(0, 10),
    //   )} onlyPrivateOrPublic=${onlyPrivateOrPublic}`,
    // )
    // const gbStart = Date.now()

    // console.log("[TokenService.getBalances] awaiting ensureContractsRegistered...")
    await this.ensureContractsRegistered()
    // console.log(
    //   "[TokenService.getBalances] ensureContractsRegistered done in",
    //   Date.now() - gbStart,
    //   "ms",
    // )
    account = account ?? this.account

    const balancePromises = tokens.map(async (token) => {
      const tokenAddress = token
      const tokenShort = tokenAddress.toString().slice(0, 10)

      // console.log(`[TokenService.getBalances] fetching tokenInfo for ${tokenShort}...`)
      const fetchInfoStart = Date.now()
      const tokenInfo = await this.fetchTokenInformation(tokenAddress)
      // console.log(
      //   `[TokenService.getBalances] tokenInfo for ${tokenShort} (${tokenInfo.symbol}) done in ${
      //     Date.now() - fetchInfoStart
      //   }ms`,
      // )

      // console.log(
      //   `[TokenService.getBalances] fetching balances for ${tokenInfo.symbol} (private=${
      //     onlyPrivateOrPublic !== Visibility.PUBLIC
      //   }, public=${onlyPrivateOrPublic !== Visibility.PRIVATE})...`,
      // )
      // const balStart = Date.now()

      const [privateBalance, publicBalance] = await Promise.all([
        onlyPrivateOrPublic === Visibility.PUBLIC
          ? Promise.resolve(0).then((v) => {
              // console.log(
              //   `[TokenService.getBalances] ${tokenInfo.symbol} private SKIPPED (public-only mode)`,
              // )
              return v
            })
          : (() => {
              // console.log(
              //   `[TokenService.getBalances] ${tokenInfo.symbol} getPrivateBalance START...`,
              // )
              // const t = Date.now()
              return this.getPrivateBalance(tokenAddress, account)
                .then((raw) => {
                  // console.log(
                  //   `[TokenService.getBalances] ${tokenInfo.symbol} getPrivateBalance RAW done in ${
                  //     Date.now() - t
                  //   }ms, raw=${raw}`,
                  // )
                  return Number(formatUnits(raw, tokenInfo.decimals))
                })
                .catch((err) => {
                  // console.warn(
                  //   `[TokenService.getBalances] ${tokenInfo.symbol} getPrivateBalance FAILED in ${
                  //     Date.now() - t
                  //   }ms: ${err.message}`,
                  // )
                  return 0
                })
            })(),
        onlyPrivateOrPublic === Visibility.PRIVATE
          ? Promise.resolve(0).then((v) => {
              console.log(
                `[TokenService.getBalances] ${tokenInfo.symbol} public SKIPPED (private-only mode)`,
              )
              return v
            })
          : (() => {
              // console.log(
              //   `[TokenService.getBalances] ${tokenInfo.symbol} getPublicBalance START...`,
              // )
              // const t = Date.now()
              return this.getPublicBalance(tokenAddress, account.getAddress())
                .then((raw) => {
                  // console.log(
                  //   `[TokenService.getBalances] ${tokenInfo.symbol} getPublicBalance RAW done in ${
                  //     Date.now() - t
                  //   }ms, raw=${raw}`,
                  // )
                  return Number(formatUnits(raw, tokenInfo.decimals))
                })
                .catch((err) => {
                  // console.warn(
                  //   `[TokenService.getBalances] ${tokenInfo.symbol} getPublicBalance FAILED in ${
                  //     Date.now() - t
                  //   }ms: ${err.message}`,
                  // )
                  return 0
                })
            })(),
      ])

      // console.log(
      //   `[TokenService.getBalances] ${tokenInfo.symbol} balances done in ${
      //     Date.now() - balStart
      //   }ms: private=${privateBalance}, public=${publicBalance}`,
      // )
      return { address: tokenAddress.toString(), privateBalance, publicBalance }
    })

    const results = await Promise.all(balancePromises)
    // console.log(`[TokenService.getBalances] ALL DONE in ${Date.now() - gbStart}ms`)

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
    const tokenShort = tokenAddress.toString().slice(0, 10)
    // console.log(`[getPublicBalance] ${tokenShort} getting tokenContract...`)
    // const t0 = Date.now()
    const tokenContract = await this.getTokenContract(tokenAddress)
    // console.log(`[getPublicBalance] ${tokenShort} got tokenContract in ${Date.now() - t0}ms`)
    try {
      // console.log(`[getPublicBalance] ${tokenShort} calling getFunctionCall...`)
      // const t1 = Date.now()
      const call = await tokenContract.methods.balance_of_public(userAddress).getFunctionCall()
      // console.log(`[getPublicBalance] ${tokenShort} getFunctionCall done in ${Date.now() - t1}ms`)
      // console.log(`[getPublicBalance] ${tokenShort} calling simulatePublicCall...`)
      // const t2 = Date.now()
      const balance = await this.wallet.simulatePublicCall(call, "bigint")
      // console.log(
      //   `[getPublicBalance] ${tokenShort} simulatePublicCall done in ${
      //     Date.now() - t2
      //   }ms, balance=${balance}`,
      // )
      return balance
    } catch (e) {
      console.log(`[getPublicBalance] ${tokenShort} simulatePublicCall failed, falling back...`, e)
      // const t3 = Date.now()
      const rawPublicBalance = await tokenContract.methods.balance_of_public(userAddress).simulate({
        from: userAccount.getAddress(),
      })
      // console.log(`[getPublicBalance] ${tokenShort} fallback simulate done in ${Date.now() - t3}ms`)
      return BigInt(rawPublicBalance.toString())
    }
  }

  /**
   * Get a raw private balance for a specific token and address
   * @param tokenAddress The token contract address
   * @param userAccount The user account to use for the simulation, this needs to be explicit now due to the
   * changes in the scopes for simulation
   * @returns The raw private balance as a bigint
   */
  public async getPrivateBalance(
    tokenAddress: AztecAddress,
    userAccount: Account = this.account,
  ): Promise<bigint> {
    // const tokenShort = tokenAddress.toString().slice(0, 10)
    // console.log(`[getPrivateBalance] ${tokenShort} START`)
    // const t0 = Date.now()
    try {
      // console.log(`[getPrivateBalance] ${tokenShort} getting tokenContract...`)
      const tokenContract = await this.getTokenContract(tokenAddress)
      // console.log(`[getPrivateBalance] ${tokenShort} got tokenContract in ${Date.now() - t0}ms`)
      // console.log(
      //   `[getPrivateBalance] ${tokenShort} calling balance_of_private.simulate()... (this is the PXE note decryption RPC)`,
      // )
      // const t1 = Date.now()
      const rawPrivateBalance = await tokenContract.methods
        .balance_of_private(userAccount.getAddress())
        .simulate({
          from: userAccount.getAddress(),
        })
      // console.log(
      //   `[getPrivateBalance] ${tokenShort} balance_of_private.simulate() done in ${
      //     Date.now() - t1
      //   }ms, raw=${rawPrivateBalance}`,
      // )
      return BigInt(rawPrivateBalance.toString())
    } catch (error) {
      // console.log(`[getPrivateBalance] ${tokenShort} FAILED in ${Date.now() - t0}ms`)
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
      // console.log(`[fetchTokenInformation] ${addressStr.slice(0, 10)} cache HIT (${cached.symbol})`)
      return cached
    }

    // console.log(
    //   `[fetchTokenInformation] ${addressStr.slice(
    //     0,
    //     10,
    //   )} cache MISS, fetching name/symbol/decimals via batched RPC...`,
    // )
    const t = Date.now()
    const tokenContract = await this.getTokenContract(address)
    const [nameCall, symbolCall, decimalsCall] = await Promise.all([
      tokenContract.methods.name().getFunctionCall(),
      tokenContract.methods.symbol().getFunctionCall(),
      tokenContract.methods.decimals().getFunctionCall(),
    ])
    const results = await this.wallet.simulatePublicCalls([nameCall, symbolCall, decimalsCall])
    const tokenNameFr = results[0]?.[0]
    if (!tokenNameFr) throw new Error("Failed to get token name")
    const decodedName = readFieldCompressedString(tokenNameFr)
    const tokenSymbolFr = results[1]?.[0]
    if (!tokenSymbolFr) throw new Error("Failed to get token symbol")
    const decodedSymbol = readFieldCompressedString(tokenSymbolFr)
    const parsedDecimals = Number(results[2]?.[0]?.toBigInt() ?? 0)
    // console.log(
    //   `[fetchTokenInformation] ${addressStr.slice(0, 10)} batched RPC done in ${
    //     Date.now() - t
    //   }ms: name=${decodedName} symbol=${decodedSymbol} decimals=${parsedDecimals}`,
    // )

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

  public async getTokenPrice(symbol: string[] = ["weth"]) {
    try {
      const response = await fetch(`${EMAIL_REGISTRY_URL}/api/prices/prices`)

      if (response.ok) {
        const data = await response.json()
        // console.log("data: ", data)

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
      deployerAccount?: Account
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

    const deploy = await deployMethod.send({
      contractAddressSalt: Fr.random(),
      universalDeploy: true,
      ...sendOptions,
    })

    await this.contractService.setContractAddress(symbol as ContractName, deploy.address)

    return deploy as TokenContract
  }

  /**
   * Deploys a new instance of the Dripper contract
   * @param options Method options including sendOptions, profile flag, and deployerAccount
   * @returns The deployed dripper contract
   */
  public async deployDripper(
    options?: MethodOptions<{
      deployerAccount?: Account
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

    const dripper = await deployMethod.send({
      ...sendOptions,
      contractAddressSalt: Fr.random(),
      universalDeploy: true,
    })

    await this.contractService.setContractAddress(DEFAULT_CONTRACTS.tokenDripper, dripper.address)

    return dripper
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
      // console.log(
      //   `[ensureContractsRegistered] waiting for ${promises.length} contract registration promises...`,
      // )
      // const t = Date.now()
      await Promise.all(promises)
      // console.log(`[ensureContractsRegistered] done in ${Date.now() - t}ms`)
    } else {
      console.log("[ensureContractsRegistered] no pending registrations")
    }
  }

  /**
   * Assert that the amount is positive (greater than zero)
   * @param amount The amount to validate
   * @param operation The operation name for error messaging
   */
  private assertPositiveAmount(amount: string | number | bigint, operation: string): void {
    const numAmount = typeof amount === "bigint" ? amount : Number(amount)
    if (numAmount <= 0) {
      throw new Error(`${operation} amount must be greater than zero`)
    }
  }

  private async getTokenContract(address: AztecAddress): Promise<TokenContract> {
    const addressStr = address.toString()
    const short = addressStr.slice(0, 10)

    const cached = this.tokenContractCache.get(addressStr)
    if (cached) {
      // console.log(`[getTokenContract] ${short} cache HIT`)
      return cached
    }

    // console.log(`[getTokenContract] ${short} cache MISS, building...`)
    // const t = Date.now()
    await this.ensureContractsRegistered()
    // console.log(`[getTokenContract] ${short} getting artifact...`)
    const artifact = await this.contractService.getArtifactForAddress(address)
    // console.log(
    //   `[getTokenContract] ${short} got artifact in ${
    //     Date.now() - t
    //   }ms, creating contract instance...`,
    // )
    const tokenContract = (await this.contractService.getContractWithArtifactAndAddress(
      address,
      this.wallet,
      artifact,
    )) as TokenContract

    // console.log(`[getTokenContract] ${short} contract instance created in ${Date.now() - t}ms`)
    this.tokenContractCache.set(addressStr, tokenContract)
    return tokenContract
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
