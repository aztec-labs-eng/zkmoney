import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Contract } from "@aztec/aztec.js/contracts"
import { Fr } from "@aztec/aztec.js/fields"
import { readFieldCompressedString } from "@aztec/aztec.js/utils"
import { Account } from "@aztec/aztec.js/account"
import { formatUnits, parseUnits } from "viem"
import { MethodOptions, ServiceContractBase } from "./ServiceBase.js"
import { ContractName } from "./contractService/index.js"
import { ObsidionTokenContract } from "../artifacts/index.js"
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { AttestedLedger } from "../attestedLedger/attestedLedger.js"
import type { BalanceResult } from "../attestedLedger/types.js"
import { AuthWitness } from "@aztec/aztec.js/authorization"
import { Capsule } from "@aztec/stdlib/tx"

export type Token = {
  address: string
  name: string
  symbol: string
  decimals: number
  logo?: string
}

export class TokenService extends ServiceContractBase {
  private tokenInfo?: Token
  private tokenContract?: ObsidionTokenContract
  private attestedLedger!: AttestedLedger

  private constructor(wallet: ObsidionWallet, public account: Account, tokenName: ContractName) {
    super(tokenName, wallet)
  }

  public static async create(
    wallet: ObsidionWallet,
    account: Account,
    tokenName: ContractName = "USDC",
    attestedLedger: AttestedLedger,
  ): Promise<TokenService> {
    const holderAccount = (await wallet.getAccounts()).some((acc) =>
      acc.item.equals(account.getAddress()),
    )

    if (!holderAccount) {
      throw new Error("Account not found in wallet")
    }

    const service = new TokenService(wallet, account, tokenName)
    service.attestedLedger = attestedLedger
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

  public setAttestedLedger(attestedLedger: AttestedLedger) {
    this.attestedLedger = attestedLedger
  }

  private requireTokenAddress(): AztecAddress {
    if (!this.contractAddress) {
      throw new Error(`Token ${this.contractName} not deployed or address not set`)
    }
    return this.contractAddress
  }

  private async requireTokenContract(): Promise<ObsidionTokenContract> {
    if (!this.tokenContract) {
      const address = this.requireTokenAddress()
      const contract = await this.getContract(address)
      this.tokenContract = contract as ObsidionTokenContract
    }
    return this.tokenContract
  }

  // ============================================================
  // PUBLIC QUERY OPERATIONS
  // ============================================================

  public async getBalance(userAccount: Account = this.account): Promise<bigint> {
    try {
      const tokenContract = await this.requireTokenContract()
      const rawPrivateBalance = await tokenContract.methods
        .balance_of_private(userAccount.getAddress())
        .simulate({
          from: userAccount.getAddress(),
        })
      return BigInt(rawPrivateBalance.result.toString())
    } catch (error) {
      throw new Error(`Failed to get private balance for ${this.requireTokenAddress()}: ${error}`)
    }
  }

  // public async getBalances(): Promise<BalanceResult> {
  //   return this.attestedLedger.computeBalances()
  // }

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

  /**
   * Build a capsule for burn_private (exit to L1).
   * Same 16-field format as transfer capsule, with recipient fields zeroed.
   */
  public async buildBurnCapsule(args: {
    amount: bigint
    noteRandomness: Fr
  }): Promise<{ capsuleData: Fr[]; noteRandomness: Fr }> {
    const capsuleData = await this.attestedLedger.buildTransferCapsule({
      noteHashInner: Fr.ZERO,
      amount: args.amount,
      noteRandomness: args.noteRandomness,
      senderNoteRandomness: args.noteRandomness,
      l1BlockNumber: 0n,
    })
    return { capsuleData, noteRandomness: args.noteRandomness }
  }

  // ============================================================
  // PUBLIC WRITE OPERATIONS
  // ============================================================

  public async sendToken(
    recipient: AztecAddress,
    amount: string,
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

    const noteRandomness = Fr.random()
    const tokenAddress = this.requireTokenAddress()

    const capsuleData = await this.attestedLedger.buildTransferCapsule({
      noteHashInner: Fr.ZERO, // TODO: precompute via computeUintNoteHashInner
      amount: rawAmount,
      noteRandomness,
      senderNoteRandomness: noteRandomness,
      l1BlockNumber: 0n, // TODO: fetch from L1
    })
    const transferCapsule = new Capsule(tokenAddress, noteRandomness, capsuleData)

    const sendOptions = await this.getSendOptions(userAccount.getAddress(), options)
    sendOptions.capsules = [...(sendOptions.capsules ?? []), transferCapsule]

    const humanReadableAmount = await this.formatAmount(rawAmount)

    const initFn = async () => {
      const interaction = tokenContract.methods.transfer_private_to_private(
        userAccount.getAddress(),
        recipient,
        rawAmount,
        noteRandomness,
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

    const initFn = async () => {
      const interaction = tokenContract.methods.mint_to_private(recipient, rawAmount)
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
  ): Promise<ObsidionTokenContract> {
    await this.ensureContractsRegistered()

    const deployerAccount = options?.deployerAccount ?? this.account
    const minter = options?.minter ?? deployerAccount.getAddress()
    const admin = deployerAccount.getAddress()
    const tokenArtifact = await this.contractService.getArtifactForContract(this.contractName)

    const sendOptions = await this.getSendOptions(deployerAccount.getAddress(), options)

    const deployMethod = Contract.deploy(
      this.wallet,
      tokenArtifact,
      [name, symbol, decimals, minter, admin],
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

    this.tokenContract = deploy.contract as ObsidionTokenContract
    this.contractAddress = this.tokenContract.address

    await this.contractService.setContractAddress(this.contractName, this.tokenContract.address)

    return this.tokenContract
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
    noteRandomness?: Fr,
  ): Promise<AuthWitness> {
    const tokenContract = await this.requireTokenContract()

    const transferCall = tokenContract.methods.transfer_private_to_private(
      sender,
      contractAddress,
      amount,
      noteRandomness ?? 0,
      0, // nonce
    )

    const authwit = await this.wallet.createAuthWit(sender, {
      caller: contractAddress,
      call: await transferCall.getFunctionCall(),
    })

    return authwit
  }

  /**
   * Construct an authwit for a caller to burn_private from a given address.
   * Used by TokenBridgeService for exit_to_l1_private (bridge calls burn_private on behalf of user).
   */
  public async constructBurnCallAuthwit(
    from: AztecAddress,
    amount: bigint,
    caller: AztecAddress,
    noteRandomness: Fr,
  ): Promise<AuthWitness> {
    const tokenContract = await this.requireTokenContract()

    const burnCall = tokenContract.methods.burn_private(from, amount, 0, noteRandomness)

    const authwit = await this.wallet.createAuthWit(from, {
      caller,
      call: await burnCall.getFunctionCall(),
    })

    return authwit
  }
}
