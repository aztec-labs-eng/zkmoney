import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { EthAddress } from "@aztec/aztec.js/addresses"
import { BlockNumber, Fr } from "@aztec/aztec.js/fields"
import { Account } from "@aztec/aztec.js/account"
import { AuthWitness } from "@aztec/aztec.js/authorization"
import {
  type Contract,
  type ContractFunctionInteraction,
  type OffchainMessage,
} from "@aztec/aztec.js/contracts"
import { Capsule, TxHash, type TxReceipt } from "@aztec/stdlib/tx"
import { formatUnits, parseUnits } from "viem"
import { MethodOptions, ServiceContractBase } from "./ServiceBase.js"
import { buildTeeOperation, requireSpendMetadataResolver } from "./teeOperation.js"
import { DEFAULT_CONTRACTS, AssertedTokenContract, type TransferEvent } from "@obsidion/contracts"
import { USDC_DECIMALS } from "@obsidion/core/constants"
import { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { assertNotCancelled } from "../obsidion/cancel/abort.js"
import type { Operation, SpendMetadataResolver } from "../oxide/index.js"
import type { TeeSigner } from "@oxide/oxide-lib/types.js"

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

/**
 * Static display metadata for THE token. The consolidated bridge does not
 * expose `name()` / `symbol()` / `decimals()` on-chain, and TokenService is
 * single-asset by construction (token == bridge == assertedToken), so the
 * user-facing identity is a hardcoded constant: "USDC" is the display
 * symbol of the assertedToken contract, not a contract identity.
 */
const TOKEN_DISPLAY_METADATA: Omit<Token, "address"> = {
  name: "USD Coin",
  symbol: "USDC",
  decimals: USDC_DECIMALS,
}

/**
 * TokenService — user-facing wrapper around the vendored AssertedTokenContract
 * for private balance + transfer operations. The contract owns balances + acts
 * as the L1 bridge endpoint.
 */
export class TokenService extends ServiceContractBase {
  private tokenInfo?: Token
  private bridgeContract?: AssertedTokenContract
  private relayerUrl?: string
  private relayerHeaders?: Record<string, string>
  private relayerSenderAddress?: AztecAddress

  private constructor(wallet: ObsidionWallet, public account: Account, teeSigner?: TeeSigner) {
    // Single-asset by construction: the contract binding is always the
    // consolidated assertedToken — callers don't (and can't) pick a token.
    super(DEFAULT_CONTRACTS.assertedToken, wallet, undefined, undefined, undefined, teeSigner)
  }

  public static async create(
    wallet: ObsidionWallet,
    account: Account,
    contractAddress?: AztecAddress,
    teeSigner?: TeeSigner,
    relayerUrl?: string,
    relayerHeaders?: Record<string, string>,
  ): Promise<TokenService> {
    const holderAccount = (await wallet.getAccounts()).some((acc) =>
      acc.item.equals(account.getAddress()),
    )

    if (!holderAccount) {
      throw new Error("Account not found in wallet")
    }

    const service = new TokenService(wallet, account, teeSigner)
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

    service.relayerUrl = relayerUrl
    service.relayerHeaders = relayerHeaders
    await service.ensureRelayerSenderRegistered()

    return service
  }

  // ============================================================
  // PUBLIC LIFECYCLE / SETUP
  // ============================================================

  /**
   * Register the bridge-relayer's L2 account as a PXE sender so claim notes
   * minted by `/sweep` jobs become visible to `balance_of_private`. Safe to
   * call repeatedly (e.g. on pull-to-refresh if the relayer wasn't up at
   * first TokenService.create).
   */
  public async ensureRelayerSenderRegistered(
    relayerUrl?: string,
    relayerHeaders?: Record<string, string>,
  ): Promise<void> {
    const url = relayerUrl ?? this.relayerUrl
    const headers = relayerHeaders ?? this.relayerHeaders
    if (!url) return

    try {
      const res = await fetch(`${url}/relayer-address`, headers ? { headers } : undefined)
      if (!res.ok) {
        console.warn(
          `[TokenService] relayer-address fetch failed (${res.status}); claim notes may stay invisible`,
        )
        return
      }
      const { address } = (await res.json()) as { address: string }
      if (!address) return

      const sender = AztecAddress.fromString(address)
      await this.wallet.pxe.registerSender(sender)
      if (!this.relayerSenderAddress?.equals(sender)) {
        console.log("[TokenService] Registered relayer as sender:", address.slice(0, 10) + "...")
      }
      this.relayerSenderAddress = sender
      this.relayerUrl = url
      this.relayerHeaders = headers
    } catch (err) {
      console.warn("[TokenService] Could not register relayer sender:", err)
    }
  }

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
   * Public async accessor for the underlying bridge contract. Delegates to
   * the private {@link requireBridgeContract} which hydrates from
   * `contractAddress` if the cached `Contract` instance hasn't been wired yet
   * — `TokenService.create` only sets `contractAddress`, so a sync accessor
   * would return undefined for fresh services. Cross-instance callers
   * (`PaylinkService` in U6, `TokenService.sendToken` / `exitToL1Private` in
   * U4) `await` this before passing the result to `buildTeeOperation`.
   */
  public async getTokenContract(): Promise<Contract> {
    return (await this.requireBridgeContract()) as unknown as Contract
  }

  /**
   * Per-operation call builder for the asserted-token contract. Mirrors oxide's
   * internal `buildOperationCall` switch at
   * `oxide/yarn-project/oxide-client/src/l2_operations.ts:86-97`. Passed (after
   * binding `tokenContract`) as the `buildOperationCall` closure to
   * {@link buildTeeOperation} for token-only batches (transfer / withdraw).
   * Paylink batches inject their own builder via `paylinkOuterCallBuilder`.
   *
   * **Sync constraint:** `buildOperationCall` is a synchronous callback returning
   * `ContractFunctionInteraction`. Do NOT introduce `await` inside — callers
   * resolve `await this.getTokenContract()` BEFORE the closure is constructed,
   * and pass the resolved contract via the first argument.
   */
  private buildTokenOperationCall(
    tokenContract: Contract,
    op: Operation,
    capsules: Capsule[],
  ): ContractFunctionInteraction {
    switch (op.kind) {
      case "claim":
        return tokenContract.methods
          .claim!(op.recipient, op.amount, op.sharedSecret, new Fr(op.messageLeafIndex))
          .with({ capsules })
      case "transfer":
        return tokenContract.methods
          .transfer_private_to_private!(op.from, op.to, op.amount, 0)
          .with({ capsules })
      case "withdraw":
        return tokenContract.methods
          .withdraw!(op.from, op.l1Recipient, op.amount)
          .with({ capsules })
      case "outerCall":
        throw new Error(
          "TokenService.buildTokenOperationCall: outerCall operations are routed through PaylinkService's own builder, not the token-side builder",
        )
    }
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
   * name/symbol/decimals on-chain; the display identity is the hardcoded
   * `TOKEN_DISPLAY_METADATA`. The address comes from `requireTokenAddress()`.
   */
  public async fetchTokenInformation(): Promise<Token> {
    if (!this.wallet || !this.account) {
      throw new Error("PXE or Aztec Node or Obsidion Account not initialized")
    }

    if (this.tokenInfo) {
      return this.tokenInfo
    }

    const address = this.requireTokenAddress()

    this.tokenInfo = {
      address: address.toString(),
      ...TOKEN_DISPLAY_METADATA,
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

    const rawAmount = useRawAmount ? BigInt(amount) : await this.parseAmount(amount)

    // Merge caller-supplied operationId onto sendOptions. With the U4 dispatch
    // path (`buildTeeOperation` + `sendAndWait`), the final `BatchCall.send`
    // routes back through `wallet.sendTx`, so op-id minting / withProvingScope
    // / persistPendingRecord / cancelled-local emits fire as expected.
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
    // and owns the synth-row terminalize. Fires before `buildTeeOperation` runs.
    assertNotCancelled(options)

    const resolveSpendMetadata = requireSpendMetadataResolver(
      options ?? {},
      "TokenService.sendToken",
    )

    // Reuse the already-resolved fee payment method from `sendOptionsBase` —
    // `getSendOptions` returned either the caller's `sendOptions` or the wallet
    // default. Calling `resolveFeePaymentMethod` again here would invoke
    // `wallet.getDefaultSendOptions` a second time (e.g. on the sponsor-zk path
    // that creates a fresh proof each call, burning quota or failing single-use
    // providers). The non-paylink TokenService paths have no `submitContext`
    // and therefore don't need the 3-step chain.
    const paymentMethod = sendOptions.fee?.paymentMethod

    return this.sendAndWait(
      async () => {
        // The consolidated bridge owns balances directly, so private transfer
        // routes through `transfer_private_to_private(from, to, amount)`. The
        // TEE-attested DA capsules built by `buildTeeOperation` accompany the
        // tx — without them, `validate_note` fails on PXE discovery and the
        // recipient's note is silently dropped.
        const tokenContract = await this.getTokenContract()
        const { batchCall, sendOpts } = await buildTeeOperation(
          {
            wallet: this.wallet,
            node: this.wallet.node,
            paymentMethod,
            // Benchmark correlation (U3) — inert unless the flag + a caller
            // operationId are both set. Flow tag = the kind send-option.
            operationId: options?.operationId,
            benchmarkFlow: options?.kind,
          },
          userAccount.getAddress(),
          {
            tokenContract,
            signer: this.getTeeSigner(),
            operations: [
              {
                kind: "transfer",
                from: userAccount.getAddress(),
                to: recipient,
                amount: rawAmount,
              },
            ],
            buildOperationCall: (op, capsules) =>
              this.buildTokenOperationCall(tokenContract, op, capsules),
            resolveSpendMetadata,
            additionalScopes: undefined,
          },
        )
        return {
          interaction: batchCall,
          sendOpts,
          amount: rawAmount,
          humanReadableAmount,
          recipient,
        }
      },
      ({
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
        // XMTP early-broadcast: now that the dispatch path exposes
        // `offchainMessages` from the real send, the sender can populate
        // `transferEventMessage` instead of leaving it undefined. The mined
        // `receipt.blockNumber` is the authoritative block hint.
        const transferEventMessage = this.buildPreMineTransferEventMessage({
          offchainMessages,
          recipient,
          txHash: TxHash.fromString(txHash),
          blockNumber: Number(receipt.blockNumber ?? 0),
        })
        return {
          txHash,
          receipt,
          amount,
          humanReadableAmount,
          recipient: recipient.toString(),
          transferEventMessage,
        }
      },
      {
        sendOptions,
        profile: options?.profile,
        operationId: options?.operationId,
        kind: options?.kind,
        // Lazy-start: the sendAndWait third-arg options bag is cherry-picked
        // (not the full `options`), so both `confirmGate` and `silent` must be
        // listed explicitly or they never reach wallet.sendTx / sendAndWait.
        // `silent` keeps the speculative pre-confirm leg from emitting
        // PROVING/FAILED status; `confirmGate` blocks signing/prove/submit until
        // the user confirms. Both undefined for non-lazy callers (inert).
        confirmGate: options?.confirmGate,
        silent: options?.silent,
      },
    )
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
      const eventBlock = BlockNumber(Number(claims.blockNumber))
      const toBlock = BlockNumber(eventBlock + 1)

      if (!message.contractAddress.equals(this.requireTokenAddress())) return false
      if (!message.recipient.equals(claims.recipient)) return false
      if (claims.txHash && !this.txHashesEqual(claims.txHash, message.txHash)) return false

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
          fromBlock: eventBlock,
          toBlock: toBlock,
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

  /**
   * Exit tokens from L2 private balance to L1. Burns tokens on L2 and emits an
   * L2->L1 message for withdrawal on L1.
   *
   * The consolidated bridge holds the balance state directly, so there is no
   * cross-contract burn and no `authwit_nonce`. The bridge's
   * `withdraw(from, l1_recipient, amount)` performs the burn internally and
   * emits the L2->L1 message.
   *
   * Ported from the legacy `TokenBridgeService.exitToL1Private` and routed
   * through `buildTeeOperation + sendAndWait` (U4), so the final
   * `BatchCall.send` flows back through `wallet.sendTx` and the
   * proving-progress + persist + cancel pipeline fires.
   */
  public async exitToL1Private(
    l1Recipient: EthAddress,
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
       * `withdraw` always nullifies spending notes.
       */
      resolveSpendMetadata?: SpendMetadataResolver
    }>,
  ) {
    await this.ensureContractsRegistered()

    const userAccount = options?.userAccount ?? this.account
    const useRawAmount = options?.useRawAmount ?? false

    const rawAmount = useRawAmount ? BigInt(amount) : await this.parseAmount(amount)

    // Merge caller-supplied operationId / kind onto sendOptions. With the U4
    // dispatch path (`buildTeeOperation` + `sendAndWait`), the final
    // `BatchCall.send` routes back through `wallet.sendTx`, so op-id minting /
    // withProvingScope / persistPendingRecord / cancelled-local emits fire as
    // expected.
    const sendOptionsBase = await this.getSendOptions(userAccount.getAddress(), options)
    const sendOptions =
      options?.operationId !== undefined || options?.kind !== undefined
        ? {
            ...sendOptionsBase,
            ...(options?.operationId !== undefined ? { operationId: options.operationId } : {}),
            ...(options?.kind !== undefined ? { kind: options.kind } : {}),
          }
        : sendOptionsBase

    this.emitInit()

    const humanReadableAmount = await this.formatAmount(rawAmount)

    // Pre-dispatch cancel gate (immediate-cancel-dismiss plan, 2026-05-12).
    // Closes the post-prep / pre-dispatch window. Mirrors the gate in
    // `TokenService.sendToken` and `PaylinkService.claimPaylink` /
    // `refundPaylink`. Caller (`useWithdrawFlow.submit`) discriminates the
    // resulting AbortError via `isPaylinkPreDispatchAbortError` and owns the
    // seed-record teardown. Fires before `buildTeeOperation` runs so a tap
    // during simulate/sign is still honored at the boundary.
    assertNotCancelled(options)

    const resolveSpendMetadata = requireSpendMetadataResolver(
      options ?? {},
      "TokenService.exitToL1Private",
    )

    // See `sendToken` for the same rationale: reuse the already-resolved fee
    // payment method from `sendOptionsBase` to avoid a duplicate
    // `wallet.getDefaultSendOptions` call (which would create a second
    // sponsor-zk payment-method proof on that path).
    const paymentMethod = sendOptions.fee?.paymentMethod

    return this.sendAndWait(
      async () => {
        const tokenContract = await this.getTokenContract()
        const { batchCall, sendOpts } = await buildTeeOperation(
          {
            wallet: this.wallet,
            node: this.wallet.node,
            paymentMethod,
            // Benchmark correlation (U3) — inert unless the flag + a caller
            // operationId are both set. Flow tag = the kind send-option.
            operationId: options?.operationId,
            benchmarkFlow: options?.kind,
          },
          userAccount.getAddress(),
          {
            tokenContract,
            signer: this.getTeeSigner(),
            operations: [
              {
                kind: "withdraw",
                from: userAccount.getAddress(),
                l1Recipient,
                amount: rawAmount,
              },
            ],
            buildOperationCall: (op, capsules) =>
              this.buildTokenOperationCall(tokenContract, op, capsules),
            resolveSpendMetadata,
            additionalScopes: undefined,
          },
        )
        return {
          interaction: batchCall,
          sendOpts,
          amount: rawAmount,
          humanReadableAmount,
        }
      },
      ({
        txHash,
        amount,
        humanReadableAmount,
        receipt,
      }: {
        txHash: string
        amount: bigint
        humanReadableAmount: string
        receipt: TxReceipt
      }) => ({
        txHash,
        amount,
        humanReadableAmount,
        l1Recipient: l1Recipient.toString(),
        blockNumber: receipt.blockNumber,
      }),
      {
        sendOptions,
        profile: options?.profile,
        operationId: options?.operationId,
        kind: options?.kind,
        // Lazy-start: the sendAndWait third-arg options bag is cherry-picked
        // (not the full `options`), so both `confirmGate` and `silent` must be
        // listed explicitly or they never reach wallet.sendTx / sendAndWait.
        // `silent` keeps the speculative pre-confirm leg from emitting
        // PROVING/FAILED status; `confirmGate` blocks signing/prove/submit until
        // the user confirms. Both undefined for non-lazy callers (inert).
        confirmGate: options?.confirmGate,
        silent: options?.silent,
      },
    )
  }

  // ============================================================
  // PUBLIC DEPLOY OPERATIONS
  // ============================================================

  /**
   * Deploy a fresh bridge instance under the assertedToken
   * `ContractName`. Token + bridge are consolidated; the resulting contract
   * IS the token from the SDK's point of view. Decimals / name / symbol are
   * sourced from the static metadata table — they are not stored on-chain.
   */
  public async deployToken(
    portal: EthAddress,
    name: string,
    symbol: string,
    decimals: number,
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
      { salt: Fr.random(), universalDeploy: true },
    ).send(sendOptions)

    this.bridgeContract = deploy.contract as AssertedTokenContract
    this.contractAddress = this.bridgeContract.address

    await this.contractService.setContractAddress(this.contractName, this.bridgeContract.address)

    return this.bridgeContract
  }

  /**
   * Deploy a fresh bridge instance. The consolidated bridge takes only the L1
   * portal address; chain id is read from `context.chain_id()` at call time
   * (matches oxide). Returned bridge owns balance storage directly.
   *
   * Ported from the legacy `TokenBridgeService.deployBridge`.
   *
   * Registry-key concern: the inherited `ServiceBase.deployContract` writes
   * the deployed address under `this.contractName`, which is always the
   * consolidated `assertedToken` — token and bridge are the same contract,
   * so the historical token-cache-corruption hazard no longer exists.
   */
  public async deployBridge(
    portal: EthAddress,
    name: string,
    symbol: string,
    decimals: number,
    options?: MethodOptions<{
      deployerAccount?: Account
    }>,
  ): Promise<AssertedTokenContract> {
    await this.ensureContractsRegistered()

    const deployerAccount = options?.deployerAccount ?? this.account
    const sendOptions = await this.getSendOptions(deployerAccount.getAddress(), options)

    if (options?.profile) {
      const bridgeArtifact = await this.contractService.getArtifactForContract(
        DEFAULT_CONTRACTS.assertedToken,
      )
      const deployMethod = AssertedTokenContract.deploy(
        this.wallet,
        bridgeArtifact,
        portal,
        name,
        symbol,
        decimals,
      )
      await this.profileInteraction(deployMethod, { from: deployerAccount.getAddress() })
    }

    const bridge = await this.deployContract(
      [portal, name, symbol, decimals],
      sendOptions,
      {
        salt: Fr.random(),
        universalDeploy: true,
      },
    )

    return bridge as AssertedTokenContract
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
