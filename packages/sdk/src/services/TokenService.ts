import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { BatchCall, Contract, type OffchainMessage } from "@aztec/aztec.js/contracts"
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

export type TokenTransferEventMessage = {
  ciphertext: Fr[]
  recipient: AztecAddress
  contractAddress: AztecAddress
  txHash: TxHash
  anchorBlockTimestamp: bigint
  blockNumber: number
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
    // BatchCall.simulate merges all three calls into one ExecutionPayload and
    // dispatches via wallet.simulateTx. Three leading public-static reads
    // get auto-fast-pathed through `simulateViaNode` -- one RPC round-trip,
    // no entrypoint construction, no private kernel work. Result `[i].result`
    // is ABI-decoded per call.
    const batch = new BatchCall(this.wallet, [
      tokenContract.methods.name(),
      tokenContract.methods.symbol(),
      tokenContract.methods.decimals(),
    ])
    const [nameRes, symbolRes, decimalsRes] = await batch.simulate({
      from: this.account.getAddress(),
    })

    // `readFieldCompressedString` expects the raw FieldCompressedString
    // payload: a single struct field where the upstream tuple-unwrap of a
    // one-field return type yields an `Fr` directly. Both `name()` and
    // `symbol()` follow this shape.
    if (!nameRes?.result) throw new Error("Failed to get token name")
    const decodedName = readFieldCompressedString(nameRes.result)
    if (!symbolRes?.result) throw new Error("Failed to get token symbol")
    const decodedSymbol = readFieldCompressedString(symbolRes.result)
    const parsedDecimals = Number(decimalsRes?.result ?? 0n)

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
      offchainMessages,
    }: {
      txHash: string
      receipt: TxReceipt
      amount: bigint
      humanReadableAmount: string
      recipient: AztecAddress
      offchainMessages: OffchainMessage[]
    }) => ({
      txHash,
      receipt,
      amount,
      humanReadableAmount,
      recipient: recipient.toString(),
      transferEventMessage: this.buildTransferEventMessage({
        offchainMessages,
        recipient,
        txHash: TxHash.fromString(txHash),
        receipt,
      }),
    })

    return this.sendAndWait(initFn, buildResult, {
      sendOptions,
      profile: options?.profile,
    })
  }

  public async consumeTransferEventAndVerifyClaims(
    message: TokenTransferEventMessage,
    claims: TokenTransferEventClaims,
  ): Promise<boolean> {
    try {
      const tokenContract = await this.requireTokenContract()
      const expectedAmount = claims.useRawAmount
        ? BigInt(claims.amount)
        : await this.parseAmount(claims.amount.toString())
      const expectedTxHash = claims.txHash ?? message.txHash
      const eventBlock = BlockNumber(Number(claims.blockNumber))
      const toBlock = BlockNumber(eventBlock + 1)

      if (!message.contractAddress.equals(this.requireTokenAddress())) return false
      if (!message.recipient.equals(claims.recipient)) return false
      if (claims.txHash && !this.txHashesEqual(claims.txHash, message.txHash)) return false

      await tokenContract.methods
        .offchain_receive([
          {
            ciphertext: message.ciphertext,
            recipient: message.recipient,
            // eslint-disable-next-line camelcase
            tx_hash: message.txHash.hash,
            // eslint-disable-next-line camelcase
            anchor_block_timestamp: message.anchorBlockTimestamp,
          },
        ])
        .simulate({ from: claims.recipientAccount?.getAddress() ?? claims.recipient })

      const events = await this.wallet.getPrivateEvents<TransferEvent>(
        ObsidionTokenContract.events.TransferEvent,
        {
          contractAddress: this.requireTokenAddress(),
          txHash: expectedTxHash,
          fromBlock: eventBlock,
          toBlock: toBlock,
          scopes: [claims.recipient],
        },
      )
      console.log("[xmtp-testnet] events", {
        eventBlock,
        toBlock,
        events,
      })
      return events.some(({ event }) => {
        return (
          this.addressesEqual(event.from, claims.sender) &&
          this.addressesEqual(event.to, claims.recipient) &&
          BigInt(event.amount) === expectedAmount
        )
      })
    } catch {
      return false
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

  private buildTransferEventMessage({
    offchainMessages,
    recipient,
    txHash,
    receipt,
  }: {
    offchainMessages: OffchainMessage[]
    recipient: AztecAddress
    txHash: TxHash
    receipt: TxReceipt
  }): TokenTransferEventMessage | undefined {
    const blockNumber = receipt.blockNumber
    if (blockNumber === undefined) {
      return undefined
    }

    return this.buildPreMineTransferEventMessage({
      offchainMessages,
      recipient,
      txHash,
      blockNumber: Number(blockNumber),
    })
  }

  /**
   * Pre-mine variant of `buildTransferEventMessage`. Used by the XMTP
   * early-broadcast call site (`usePaymentFlow`) at txHash-time — i.e.
   * immediately after `aztecNode.sendTx` returns, BEFORE the receipt
   * exists. The caller supplies the current node head as the
   * `blockNumber` hint; the receiver overrides it with the receipt-derived
   * block before verifying (codec is unchanged).
   *
   * Unlike the private post-mine helper, this does NOT short-circuit on a
   * missing `blockNumber` — the caller always provides one. It still
   * returns `undefined` when no matching offchain message exists for the
   * recipient (that's a legitimate "nothing to broadcast" case, e.g.
   * recipient mismatch).
   *
   * Inputs the caller already has at txHash-time:
   *   - `offchainMessages`: from `result.sentTx`
   *   - `recipient`: the send target
   *   - `txHash`: the resolved `result.txHash`
   *   - `blockNumber`: `await wallet.node.getBlockNumber()` (the hint)
   */
  public buildPreMineTransferEventMessage({
    offchainMessages,
    recipient,
    txHash,
    blockNumber,
  }: {
    offchainMessages: OffchainMessage[]
    recipient: AztecAddress
    txHash: TxHash
    blockNumber: number
  }): TokenTransferEventMessage | undefined {
    const message = offchainMessages.find(
      (candidate) =>
        candidate.contractAddress.equals(this.requireTokenAddress()) &&
        candidate.recipient.equals(recipient),
    )

    if (!message) {
      return undefined
    }

    return {
      ciphertext: message.payload,
      recipient: message.recipient,
      contractAddress: message.contractAddress,
      txHash,
      anchorBlockTimestamp: message.anchorBlockTimestamp,
      blockNumber,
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

  private txHashesEqual(left: TxHash, right: TxHash): boolean {
    return left.equals(right)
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
