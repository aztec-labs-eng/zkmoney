import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Contract } from "@aztec/aztec.js/contracts"
import { Fr } from "@aztec/aztec.js/fields"
import { readFieldCompressedString } from "@aztec/aztec.js/utils"
import { Account } from "@aztec/aztec.js/account"
import { formatUnits, parseUnits } from "viem"
import { EMAIL_REGISTRY_URL, Visibility } from "../utils/index.js"
import { MethodOptions, ServiceContractBase } from "./ServiceBase.js"
import { ContractName } from "./contractService/index.js"
import { TokenContract } from "../artifacts/index.js"
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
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

export class TokenService extends ServiceContractBase {
  private tokenInfo?: Token
  private tokenContract?: TokenContract

  private constructor(wallet: ObsidionWallet, public account: Account, tokenName: ContractName) {
    super(tokenName, wallet)
  }

  public static async create(
    wallet: ObsidionWallet,
    account: Account,
    tokenName: ContractName = "USDC",
  ): Promise<TokenService> {
    const holderAccount = (await wallet.getAccounts()).some((acc) =>
      acc.item.equals(account.getAddress()),
    )

    if (!holderAccount) {
      throw new Error("Account not found in wallet")
    }

    const service = new TokenService(wallet, account, tokenName)
    await service.ensureContractsRegistered()

    // Try to resolve existing address
    try {
      const address = await service.getContractAddress()
      service.contractAddress = address
    } catch {
      // Token not deployed yet — that's OK for deploy scenarios
    }

    return service
  }

  // ============================================================
  // PUBLIC LIFECYCLE / SETUP
  // ============================================================

  public get tokenAddress(): AztecAddress {
    if (!this.contractAddress) {
      throw new Error(`Token ${this.contractName} not deployed or address not set`)
    }
    return this.contractAddress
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

  private requireTokenAddress(): AztecAddress {
    if (!this.contractAddress) {
      throw new Error(`Token ${this.contractName} not deployed or address not set`)
    }
    return this.contractAddress
  }

  private async requireTokenContract(): Promise<TokenContract> {
    if (!this.tokenContract) {
      const address = this.requireTokenAddress()
      const contract = await this.getContract(address)
      this.tokenContract = contract as TokenContract
    }
    return this.tokenContract
  }

  // ============================================================
  // PUBLIC QUERY OPERATIONS
  // ============================================================

  public async getBalance(account?: Account, onlyPrivateOrPublic?: Visibility): Promise<Balance> {
    account = account ?? this.account
    const tokenInfo = await this.fetchTokenInformation()

    const [privateBalance, publicBalance] = await Promise.all([
      onlyPrivateOrPublic === Visibility.PUBLIC
        ? Promise.resolve(0)
        : this.getPrivateBalance(account)
            .then((raw) => Number(formatUnits(raw, tokenInfo.decimals)))
            .catch(() => 0),
      onlyPrivateOrPublic === Visibility.PRIVATE
        ? Promise.resolve(0)
        : this.getPublicBalance(account.getAddress())
            .then((raw) => Number(formatUnits(raw, tokenInfo.decimals)))
            .catch(() => 0),
    ])

    return { privateBalance, publicBalance }
  }

  public async getPublicBalance(
    userAddress: AztecAddress,
    userAccount: Account = this.account,
  ): Promise<bigint> {
    const tokenContract = await this.requireTokenContract()
    try {
      const call = await tokenContract.methods.balance_of_public(userAddress).getFunctionCall()
      const balance = await this.wallet.simulatePublicCall(call, "bigint")
      return balance
    } catch (e) {
      const rawPublicBalance = await tokenContract.methods.balance_of_public(userAddress).simulate({
        from: userAccount.getAddress(),
      })
      return BigInt(rawPublicBalance.toString())
    }
  }

  public async getPrivateBalance(userAccount: Account = this.account): Promise<bigint> {
    try {
      const tokenContract = await this.requireTokenContract()
      const rawPrivateBalance = await tokenContract.methods
        .balance_of_private(userAccount.getAddress())
        .simulate({
          from: userAccount.getAddress(),
        })
      return BigInt(rawPrivateBalance.toString())
    } catch (error) {
      throw new Error(`Failed to get private balance for ${this.requireTokenAddress()}: ${error}`)
    }
  }

  public async fetchTokenInformation(): Promise<Token> {
    if (!this.wallet || !this.account) {
      throw new Error("PXE or Aztec Node or Obsidion Account not initialized")
    }

    if (this.tokenInfo) {
      return this.tokenInfo
    }

    const address = this.requireTokenAddress()
    const tokenContract = await this.requireTokenContract()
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

    this.tokenInfo = {
      address: address.toString(),
      name: decodedName,
      symbol: decodedSymbol,
      decimals: parsedDecimals,
    }

    return this.tokenInfo
  }

  // ============================================================
  // PUBLIC WRITE OPERATIONS
  // ============================================================

  public async sendToken(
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

    const tokenContract = await this.requireTokenContract()

    const rawAmount = useRawAmount ? BigInt(amount) : await this.parseAmount(amount)

    const sendOptions = await this.getSendOptions(userAccount.getAddress(), options)

    const humanReadableAmount = await this.formatAmount(rawAmount)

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

  public async mintToken(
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

    const tokenContract = await this.requireTokenContract()

    const rawAmount = useRawAmount ? BigInt(amount) : await this.parseAmount(amount)

    const humanReadableAmount = await this.formatAmount(rawAmount)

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

  // ============================================================
  // PUBLIC DEPLOY OPERATIONS
  // ============================================================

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
    const minter = options?.minter ?? deployerAccount.getAddress()
    const tokenArtifact = await this.contractService.getArtifactForContract(this.contractName)

    const sendOptions = await this.getSendOptions(deployerAccount.getAddress(), options)

    const deployMethod = Contract.deploy(
      this.wallet,
      tokenArtifact,
      [name, symbol, decimals, minter, deployerAccount.getAddress()],
      "constructor_with_minter",
    )

    if (options?.profile) {
      await this.profileInteraction(deployMethod, { from: deployerAccount.getAddress() })
    }

    const deploy = await deployMethod.send({
      contractAddressSalt: Fr.random(),
      universalDeploy: true,
      ...sendOptions,
    })

    this.contractAddress = deploy.address
    this.tokenContract = undefined
    this.tokenInfo = undefined
    await this.contractService.setContractAddress(this.contractName, deploy.address)

    return deploy as TokenContract
  }

  // ============================================================
  // PUBLIC UTILITIES
  // ============================================================

  public async parseAmount(amount: string | number): Promise<bigint> {
    const tokenInfo = await this.fetchTokenInformation()
    try {
      return parseUnits(amount.toString(), tokenInfo.decimals)
    } catch {
      throw new Error(`Invalid amount format: ${amount}`)
    }
  }

  public async formatAmount(amount: bigint | number): Promise<string> {
    const tokenInfo = await this.fetchTokenInformation()
    try {
      return formatUnits(BigInt(amount), tokenInfo.decimals)
    } catch {
      throw new Error(`Invalid amount format: ${amount}`)
    }
  }

  // ============================================================
  // PRIVATE HELPERS
  // ============================================================

  private assertPositiveAmount(amount: string | number | bigint, operation: string): void {
    const numAmount = typeof amount === "bigint" ? amount : Number(amount)
    if (numAmount <= 0) {
      throw new Error(`${operation} amount must be greater than zero`)
    }
  }

  // ============================================================
  // PAYLINK CONSTRUCTION HELPERS
  // ============================================================

  public async constructTransferCallAuthwit(
    amount: bigint,
    sender: AztecAddress,
    contractAddress: AztecAddress,
  ): Promise<AuthWitness> {
    const tokenContract = await this.requireTokenContract()

    const transferCall = tokenContract.methods.transfer_private_to_private(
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
