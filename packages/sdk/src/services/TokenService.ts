import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { EthAddress } from "@aztec/aztec.js/addresses"
import { BlockNumber, Fr } from "@aztec/aztec.js/fields"
import { Account } from "@aztec/aztec.js/account"
import { AuthWitness } from "@aztec/aztec.js/authorization"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { type OffchainMessage } from "@aztec/aztec.js/contracts"
import { TxHash, type TxReceipt } from "@aztec/stdlib/tx"
import { formatUnits, parseUnits } from "viem"
import { MethodOptions, ServiceContractBase } from "./ServiceBase.js"
import {
  ContractName,
  DEFAULT_CONTRACTS,
  AssertedTokenContract,
  type TransferEvent,
} from "@obsidion/contracts"
import { DEFAULT_DECIMALS, USDC_DECIMALS } from "@obsidion/core/constants"
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { makePaylinkPreDispatchAbortError } from "../obsidion/cancel/abort.js"
import { submit } from "@oxide/oxide-client/l2_operations.js"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import type { TeeSigner } from "@oxide/tee/types.js"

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

const TRANSFER_EVENT_LOG_PREFIX = "[TokenService.transferEvent]"

/**
 * Static token metadata. The consolidated bridge does not expose `name()` /
 * `symbol()` / `decimals()` on-chain; metadata is sourced from this table
 * per `ContractName`. USDC / DAI / WETH all share the same bridge artifact
 * and are distinguished by their deployed address.
 */
const TOKEN_METADATA: Record<string, Omit<Token, "address">> = {
  USDC: { name: "USD Coin", symbol: "USDC", decimals: USDC_DECIMALS },
  DAI: { name: "Dai Stablecoin", symbol: "DAI", decimals: DEFAULT_DECIMALS },
  WETH: { name: "Wrapped Ether", symbol: "WETH", decimals: DEFAULT_DECIMALS },
}

const getStaticTokenMetadata = (name: ContractName): Omit<Token, "address"> => {
  return (
    TOKEN_METADATA[name] ?? {
      name: String(name),
      symbol: String(name),
      decimals: DEFAULT_DECIMALS,
    }
  )
}

/**
 * TokenService — user-facing wrapper around the vendored AssertedTokenContract
 * for private balance + transfer operations. The contract owns balances + acts
 * as the L1 bridge endpoint.
 */
export class TokenService extends ServiceContractBase {
  private tokenInfo?: Token
  private bridgeContract?: AssertedTokenContract

  private constructor(
    wallet: ObsidionWallet,
    public account: Account,
    tokenName: ContractName,
    teeSigner?: TeeSigner,
  ) {
    super(tokenName, wallet, undefined, undefined, undefined, teeSigner)
  }

  public static async create(
    wallet: ObsidionWallet,
    account: Account,
    tokenName: ContractName = "USDC",
    contractAddress?: AztecAddress,
    teeSigner?: TeeSigner,
  ): Promise<TokenService> {
    const holderAccount = (await wallet.getAccounts()).some((acc) =>
      acc.item.equals(account.getAddress()),
    )

    if (!holderAccount) {
      throw new Error("Account not found in wallet")
    }

    const service = new TokenService(wallet, account, tokenName, teeSigner)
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

  private async requireBridgeContract(): Promise<AssertedTokenContract> {
    if (!this.bridgeContract) {
      const address = this.requireTokenAddress()
      const contract = await this.getContract(address)
      this.bridgeContract = contract as AssertedTokenContract
    }
    return this.bridgeContract
  }

  /**
   * Public accessor for the AssertedTokenContract instance. Needed by callers
   * that drive `submit()` themselves — notably `PaylinkService`, which routes
   * deposit/claim/refund through `submit({operations: [{kind: "outerCall"}]})`
   * and needs the token contract for `collectTokenEffects` filtering and
   * capsule slot derivation.
   */
  public async getTokenContract(): Promise<AssertedTokenContract> {
    return this.requireBridgeContract()
  }

  /**
   * Public re-exposure of the inherited protected `getTeeSigner`. Callers that
   * compose with TokenService — e.g. `PaylinkService` routing through the
   * same oxide pipeline — need the signer without subclassing.
   */
  public getTokenTeeSigner(): TeeSigner {
    return this.getTeeSigner()
  }

  // ============================================================
  // PUBLIC QUERY OPERATIONS
  // ============================================================

  public async getBalance(userAccount: Account = this.account): Promise<bigint> {
    try {
      const bridgeContract = await this.requireBridgeContract()
      const simulationResult = await bridgeContract.methods
        .balance_of_private(userAccount.getAddress())
        .simulate({
          from: userAccount.getAddress(),
        })
      return BigInt(simulationResult.result.toString())
    } catch (error) {
      throw new Error(`Failed to get private balance for ${this.requireTokenAddress()}: ${error}`)
    }
  }

  /**
   * Token metadata. The consolidated bridge does not expose
   * name/symbol/decimals on-chain; we source these from a static table keyed
   * by `ContractName`. The address comes from `requireTokenAddress()`.
   */
  public async fetchTokenInformation(): Promise<Token> {
    if (!this.wallet || !this.account) {
      throw new Error("PXE or Aztec Node or Obsidion Account not initialized")
    }

    if (this.tokenInfo) {
      return this.tokenInfo
    }

    const address = this.requireTokenAddress()
    const meta = getStaticTokenMetadata(this.contractName)

    this.tokenInfo = {
      address: address.toString(),
      ...meta,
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
      /**
       * Resolves spend metadata for each nullified note the TEE will sign
       * over. Production (mobile/web) callers obtain this via
       * `ObsidionAccountContractManager.makeSpendMetadataResolver()`. Test
       * fixtures bind it directly to `buildSpendMetadata` from
       * `@oxide/oxide-client` for Schnorr-fixture accounts. Required because
       * `transfer` always nullifies spending notes.
       */
      resolveSpendMetadata?: SpendMetadataResolver
    }>,
  ) {
    this.assertPositiveAmount(amount, "Send")
    this.emitInit()

    const userAccount = options?.userAccount ?? this.account
    const useRawAmount = options?.useRawAmount ?? false

    const bridgeContract = await this.requireBridgeContract()

    const rawAmount = useRawAmount ? BigInt(amount) : await this.parseAmount(amount)

    // Merge caller-supplied operationId onto sendOptions. NOTE: routing
    // through oxide's `submit()` means the underlying BatchCall.send bypasses
    // `wallet.sendTx`, so the wallet-override's op-id minting /
    // withProvingScope / persistPendingRecord / cancelled-local emit machinery
    // does NOT fire for this flow. The merged options are still forwarded for
    // metadata consistency and to expose the fee payment method to submit().
    // See `ServiceBase.submitAndWait` for the full follow-up TODO.
    const sendOptionsBase = await this.getSendOptions(userAccount.getAddress(), options)
    const sendOptions =
      options?.operationId !== undefined
        ? { ...sendOptionsBase, operationId: options.operationId }
        : sendOptionsBase

    const humanReadableAmount = await this.formatAmount(rawAmount)

    // Pre-dispatch cancel gate (immediate-cancel-dismiss plan, 2026-05-12).
    // Closes the post-prep / pre-dispatch window. Caller
    // (`useTokenAction.sendToken` → `usePaymentFlow.handleConfirmSend`)
    // discriminates the resulting AbortError via `isPaylinkPreDispatchAbortError`
    // and owns the synth-row terminalize. Fires before `submit()` runs.
    if (options?.isCancelled?.()) {
      throw makePaylinkPreDispatchAbortError()
    }

    const teeSigner = this.getTeeSigner()
    const resolveSpendMetadata = options?.resolveSpendMetadata
    if (!resolveSpendMetadata) {
      throw new Error(
        "[TokenService.sendToken] `resolveSpendMetadata` is required: transfer nullifies notes, and oxide's submit() needs a resolver to hydrate them for TEE signing. Pass `accountManager.makeSpendMetadataResolver()` (ObsidionAccount) or `buildSpendMetadata`-backed resolver (Schnorr fixtures).",
      )
    }

    const paymentMethod = sendOptions.fee?.paymentMethod as SponsoredFeePaymentMethod | undefined

    const submitFn = async () => {
      // The consolidated bridge owns balances directly, so private transfer
      // routes through `transfer(from, to, amount)` on the bridge contract,
      // wrapped in oxide's submit() so the TEE-attested DA capsules accompany
      // the tx — without them, `validate_note` fails on PXE discovery and the
      // recipient's note is silently dropped.
      const { receipt, offchainMessages } = await submit(
        {
          wallet: this.wallet,
          node: this.wallet.node,
          paymentMethod,
        },
        userAccount.getAddress(),
        {
          contract: bridgeContract,
          signer: teeSigner,
          operations: [
            {
              kind: "transfer",
              from: userAccount.getAddress(),
              to: recipient,
              amount: rawAmount,
            },
          ],
          resolveSpendMetadata,
        },
      )
      return {
        receipt,
        offchainMessages,
        amount: rawAmount,
        humanReadableAmount,
        recipient,
      }
    }

    const buildResult = ({
      txHash,
      receipt,
      offchainMessages,
      amount,
      humanReadableAmount,
      recipient,
    }: {
      txHash: string
      receipt: TxReceipt
      offchainMessages: OffchainMessage[]
      amount: bigint
      humanReadableAmount: string
      recipient: AztecAddress
    }) => {
      if (receipt.blockNumber === undefined) {
        throw new Error(
          "TokenService.sendToken: mined receipt missing blockNumber (cannot build transferEventMessage)",
        )
      }
      const match = offchainMessages.find(
        (candidate) =>
          candidate.contractAddress.equals(this.requireTokenAddress()) &&
          candidate.recipient.equals(recipient),
      )
      const transferEventMessage: TokenTransferEventMessage | undefined = match
        ? {
            ciphertext: match.payload,
            recipient: match.recipient,
            contractAddress: match.contractAddress,
            txHash: receipt.txHash,
            anchorBlockTimestamp: match.anchorBlockTimestamp,
            blockNumber: Number(receipt.blockNumber),
          }
        : undefined
      return {
        txHash,
        receipt,
        amount,
        humanReadableAmount,
        recipient: recipient.toString(),
        transferEventMessage,
      }
    }

    return this.submitAndWait(submitFn, buildResult, {
      sendOptions,
      profile: options?.profile,
      operationId: options?.operationId,
    })
  }

  /**
   * Verify an off-chain `TokenTransferEventMessage` (broadcast over XMTP by a
   * sender) against the recipient's local PXE state. Drives `offchain_receive`
   * to surface the note locally, then cross-checks the `TransferEvent` log
   * for `{from, to, amount}`.
   */
  public async consumeTransferEventAndVerifyClaims(
    message: TokenTransferEventMessage,
    claims: TokenTransferEventClaims,
  ): Promise<boolean> {
    try {
      const bridgeContract = await this.requireBridgeContract()
      const expectedAmount = claims.useRawAmount
        ? BigInt(claims.amount)
        : await this.parseAmount(claims.amount.toString())
      const expectedTxHash = claims.txHash ?? message.txHash
      // `claims.blockNumber` is a scan hint, not a strict claim — widen on both sides so a
      // stale-by-one or already-mined-further hint still catches the event. PXE's
      // `[fromBlock, toBlock)` is inclusive/exclusive, so bump toBlock by 1 to include the latest.
      const hint = Number(claims.blockNumber)
      const latest = Number(await this.wallet.node.getBlockNumber())
      const fromBlock = BlockNumber(Math.max(0, hint - 1))
      const toBlock = BlockNumber(Math.max(hint, latest) + 1)

      if (!message.contractAddress.equals(this.requireTokenAddress())) {
        return false
      }
      if (!message.recipient.equals(claims.recipient)) {
        return false
      }
      if (claims.txHash && !this.txHashesEqual(claims.txHash, message.txHash)) {
        return false
      }

      console.log(`${TRANSFER_EVENT_LOG_PREFIX} offchain_receive simulate`, {
        tx_hash_fr: message.txHash.hash.toString(),
        anchor_block_timestamp: message.anchorBlockTimestamp.toString(),
      })

      await bridgeContract.methods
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
        AssertedTokenContract.events.TransferEvent,
        {
          contractAddress: this.requireTokenAddress(),
          txHash: expectedTxHash,
          fromBlock,
          toBlock,
          scopes: [claims.recipient],
        },
      )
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

    const bridgeContract = await this.requireBridgeContract()

    const rawAmount = useRawAmount ? BigInt(amount) : await this.parseAmount(amount)

    const humanReadableAmount = await this.formatAmount(rawAmount)

    const sendOptions = await this.getSendOptions(userAccount.getAddress(), options)

    const initFn = async () => {
      const interaction = bridgeContract.methods.mint_to_private(recipient, rawAmount)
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

  /**
   * Deploy a fresh bridge instance under this `TokenService`'s configured
   * `ContractName`. Token + bridge are consolidated; the resulting contract
   * IS the token from the SDK's point of view. Decimals / name / symbol are
   * sourced from the static metadata table — they are not stored on-chain.
   */
  public async deployToken(
    portal: EthAddress,
    name: string,
    symbol: string,
    decimals: number,
    minter: AztecAddress,
    admin: AztecAddress,
    options?: MethodOptions<{
      deployerAccount?: Account
    }>,
  ): Promise<AssertedTokenContract> {
    await this.ensureContractsRegistered()

    const deployerAccount = options?.deployerAccount ?? this.account
    const bridgeArtifact = await this.contractService.getArtifactForContract(this.contractName)
    const sendOptions = await this.getSendOptions(deployerAccount.getAddress(), options)

    if (options?.profile) {
      const deployMethod = AssertedTokenContract.deploy(
        this.wallet,
        bridgeArtifact,
        portal,
        name,
        symbol,
        decimals,
        minter,
        admin,
      )
      await this.profileInteraction(deployMethod, { from: deployerAccount.getAddress() })
    }

    const deploy = await AssertedTokenContract.deploy(
      this.wallet,
      bridgeArtifact,
      portal,
      name,
      symbol,
      decimals,
      minter,
      admin,
      { salt: Fr.random(), universalDeploy: true },
    ).send(sendOptions)

    this.bridgeContract = deploy.contract as AssertedTokenContract
    this.contractAddress = this.bridgeContract.address
    this.tokenInfo = {
      address: this.bridgeContract.address.toString(),
      name,
      symbol,
      decimals,
    }

    await this.contractService.setContractAddress(this.contractName, this.bridgeContract.address)

    return this.bridgeContract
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

  /**
   * Build a `TokenTransferEventMessage` from the offchain messages emitted
   * during a private transfer. Used by the XMTP early-broadcast call site
   * (`usePaymentFlow`) at txHash-time — i.e. immediately after
   * `aztecNode.sendTx` returns, BEFORE the receipt exists. The caller
   * supplies the current node head as the `blockNumber` hint; the receiver
   * overrides it with the receipt-derived block before verifying (codec is
   * unchanged).
   *
   * Returns `undefined` when no matching offchain message exists for the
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
  // PAYLINK CONSTRUCTION HELPERS — paylink-driven transfer needs a
  // contract-side redesign. The consolidated bridge's `transfer` asserts
  // `from == msg_sender`, so the authwit produced here will not satisfy
  // on-chain checks for cross-contract paylink flows. The method stays on the
  // surface for compile-time compatibility; replace with a paylink-redesign
  // path when `PaylinkService` migrates.
  // ============================================================

  /**
   * @deprecated The bridge's `transfer(from, to, amount)` requires
   * `from == msg_sender`, so this authwit will not validate when called from
   * a different contract. Retained for build compatibility with
   * `PaylinkService`; replace with a paylink-redesign path.
   */
  public async constructTransferCallAuthwit(
    amount: bigint,
    sender: AztecAddress,
    contractAddress: AztecAddress,
  ): Promise<AuthWitness> {
    const bridgeContract = await this.requireBridgeContract()

    const transferCall = bridgeContract.methods.transfer_private_to_private(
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

// Re-export for parity with the prior surface — callers that imported
// `DEFAULT_CONTRACTS` from this module still resolve.
export { DEFAULT_CONTRACTS }
