import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Contract } from "@aztec/aztec.js/contracts"
import { BlockNumber, Fr } from "@aztec/aztec.js/fields"
import { readFieldCompressedString } from "@aztec/aztec.js/utils"
import { Account } from "@aztec/aztec.js/account"
import { formatUnits, parseUnits } from "viem"
import { MethodOptions, ServiceContractBase } from "./ServiceBase.js"
import { ContractName, ObsidionTokenContract, type TransferEvent } from "@obsidion/contracts"
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { AuthWitness } from "@aztec/aztec.js/authorization"
import { TxHash, type TxReceipt } from "@aztec/stdlib/tx"
import { makePaylinkPreDispatchAbortError } from "../obsidion/cancel/abort.js"

export type Token = {
  address: string
  name: string
  symbol: string
  decimals: number
  logo?: string
}

export type TokenTransferEventClaims = {
  sender: AztecAddress
  recipient: AztecAddress
  amount: string | number | bigint
  blockNumber: number | bigint
  txHash?: TxHash
  recipientAccount?: Account
  useRawAmount?: boolean
}

/**
 * Discriminated result of `TokenService.verifyTransferClaims`.
 *
 */
export type VerifyTransferClaimsResult =
  | {
      ok: true
      event: {
        from: AztecAddress
        to: AztecAddress
        amount: bigint
        blockNumber: number
      }
    }
  | { ok: false; reason: "mismatch" | "not-yet-available" | "threw"; cause?: unknown }

export class TokenService extends ServiceContractBase {
  private tokenInfo?: Token
  private tokenContract?: ObsidionTokenContract

  private constructor(wallet: ObsidionWallet, public account: Account, tokenName: ContractName) {
    super(tokenName, wallet)
  }

  public static async create(
    wallet: ObsidionWallet,
    account: Account,
    tokenName: ContractName = "USDC",
    contractAddress?: AztecAddress,
  ): Promise<TokenService> {
    const holderAccount = (await wallet.getAccounts()).some((acc) =>
      acc.item.equals(account.getAddress()),
    )

    if (!holderAccount) {
      throw new Error("Account not found in wallet")
    }

    const service = new TokenService(wallet, account, tokenName)
    await service.ensureContractsRegistered()

    if (contractAddress) {
      service.contractAddress = contractAddress
    } else {
      // Try to resolve existing address
      try {
        const address = await service.getContractAddress()
        service.contractAddress = address
      } catch {
        // Token not deployed yet — that's OK for deploy scenarios
      }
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
      const simulationResult = await tokenContract.methods
        .balance_of_private(userAccount.getAddress())
        .simulate({
          from: userAccount.getAddress(),
        })
      return BigInt(simulationResult.result.toString())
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

    // Merge the caller-supplied `operationId` onto the
    // send options so it lands on `wallet.sendTx`'s opts via `interaction.send`.
    // `ServiceBase.sendAndWait` spreads `options.sendOptions` into the wallet
    // call; the op id has to live on the same object that gets spread.
    const sendOptionsBase = await this.getSendOptions(userAccount.getAddress(), options)
    const sendOptions =
      options?.operationId !== undefined
        ? { ...sendOptionsBase, operationId: options.operationId }
        : sendOptionsBase

    const humanReadableAmount = await this.formatAmount(rawAmount)

    // Pre-dispatch cancel gate (immediate-cancel-dismiss plan, 2026-05-12).
    // Closes the post-prep / pre-`withProvingScope` window where a Cancel
    // tap would otherwise let the wallet dispatch a visibly-cancelled send.
    // Mirrors the gate in `PaylinkService.claimPaylink` / `refundPaylink`.
    // Caller (`useTokenAction.sendToken` → `usePaymentFlow.handleConfirmSend`)
    // discriminates the resulting AbortError via `isPaylinkPreDispatchAbortError`
    // and owns the synth-row terminalize.
    if (options?.isCancelled?.()) {
      throw makePaylinkPreDispatchAbortError()
    }

    const initFn = async () => {
      const interaction = tokenContract.methods.transfer_private_to_private(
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
      receipt: TxReceipt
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

  public async verifyTransferClaims(
    claims: TokenTransferEventClaims,
  ): Promise<VerifyTransferClaimsResult> {
    const eventBlock = BlockNumber(Number(claims.blockNumber))

    let expectedAmount: bigint
    try {
      expectedAmount = claims.useRawAmount
        ? BigInt(claims.amount)
        : await this.parseAmount(claims.amount.toString())
    } catch (cause) {
      return { ok: false, reason: "threw", cause }
    }

    let events
    try {
      events = await this.wallet.getPrivateEvents<TransferEvent>(
        ObsidionTokenContract.events.TransferEvent,
        {
          contractAddress: this.requireTokenAddress(),
          txHash: claims.txHash,
          fromBlock: eventBlock,
          scopes: [claims.recipient],
        },
      )
    } catch (cause) {
      return { ok: false, reason: "threw", cause }
    }

    if (events.length === 0) {
      return { ok: false, reason: "not-yet-available" }
    }

    const match = events.find(
      ({ event }) =>
        this.addressesEqual(event.from, claims.sender) &&
        this.addressesEqual(event.to, claims.recipient) &&
        BigInt(event.amount) === expectedAmount,
    )

    if (!match) {
      return { ok: false, reason: "mismatch" }
    }

    return {
      ok: true,
      event: {
        from: AztecAddress.fromString(match.event.from.toString()),
        to: AztecAddress.fromString(match.event.to.toString()),
        amount: BigInt(match.event.amount),
        blockNumber: match.metadata.l2BlockNumber,
      },
    }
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
      { salt: Fr.random(), universalDeploy: true },
    )

    if (options?.profile) {
      await this.profileInteraction(deployMethod, { from: deployerAccount.getAddress() })
    }

    const deploy = await deployMethod.send(sendOptions)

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

  // TODO: These should be generic helpers, could just be asserts
  private addressesEqual(actual: unknown, expected: AztecAddress): boolean {
    const equals = (actual as { equals?: (other: AztecAddress) => boolean } | undefined)?.equals
    if (typeof equals === "function") {
      return equals.call(actual, expected)
    }

    const toString = (actual as { toString?: () => string } | undefined)?.toString
    if (typeof toString !== "function") {
      return false
    }

    return toString.call(actual).toLowerCase() === expected.toString().toLowerCase()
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
    nonce: Fr,
  ): Promise<AuthWitness> {
    const tokenContract = await this.requireTokenContract()

    const burnCall = tokenContract.methods.burn_private(from, amount, nonce)

    const authwit = await this.wallet.createAuthWit(from, {
      caller,
      call: await burnCall.getFunctionCall(),
    })

    return authwit
  }
}
