import { planWithdrawal, type WithdrawalOptions } from "../withdrawal/plainWithdrawal.js"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { EthAddress } from "@aztec-labs/aztec.js/addresses"
import { BlockNumber, Fr } from "@aztec-labs/aztec.js/fields"
import { type Account, NO_FROM } from "@aztec-labs/aztec.js/account"
import { type AuthWitness, computeAuthWitMessageHash } from "@aztec-labs/aztec.js/authorization"
import { type FieldLike } from "@aztec-labs/aztec.js/abi"
import type { Contract } from "@aztec-labs/aztec.js/contracts"
import type { TxHash, TxReceipt } from "@aztec-labs/stdlib/tx"
import { formatUnits, parseUnits } from "viem"
import { type MethodOptions, ServiceContractBase } from "../ServiceBase.js"
import { isAlreadyClaimedDepositError } from "./depositReceipt.js"
import { buildTeeOperation, requireSpendMetadataResolver } from "../tee/teeOperation.js"
import { buildSponsoredTeeOperation } from "../tee/sponsoredTeeOperation.js"
import { sponsoredAccounts } from "../claimFpc/sponsoredAccounts.js"
import {
  type ClaimSponsorContext,
  type PreauthorizedIntents,
  authorizeSponsoredBatch,
  chainInfoFields,
  preauthorizedBatch,
  registerSponsorFpc,
} from "../claimFpc/claimSponsor.js"
import { ObsidionAccount } from "../../obsidion/alpha/account/ObsidionAccount.js"
import {
  DEFAULT_CONTRACTS,
  OxideTokenContract,
  OxideTupleUnresolvedError,
  ensureContractRegisteredInPXE,
  type Transfer as TransferEvent,
} from "@obsidion/contracts"
import { emptyTransferMeta } from "@obsidion/core/constants"
import { bestEffort, WalletError } from "@obsidion/core/errors"
import type { ObsidionWallet, TxHashCallback } from "../../obsidion/ObsidionWallet.js"
import { buildTransferMetaForSend, decodeTransferMeta } from "./transferMeta.js"
import type {
  DepositSpendMetadataResolver,
  Operation,
  SpendMetadataResolver,
} from "../../oxide/index.js"
import type { RegisteredTeeSigner } from "@oxide/oxide-client/types.js"
import { publishAndLockOxideTokenWithArtifact } from "@oxide/oxide-client/token_registration.js"
import type { OxideTokenImmutables } from "@oxide/oxide-lib/token_immutables.js"
import { buildTokenOperationCall } from "../tee/tokenOperationCall.js"

function sponsoredTransferOp(
  from: AztecAddress,
  to: AztecAddress,
  amount: bigint,
  authwitNonce: Fr,
  display: Parameters<typeof buildTransferMetaForSend>[0],
): Operation {
  return {
    kind: "transfer",
    from,
    to,
    amount,
    authwitNonce,
    meta: buildTransferMetaForSend(display),
  }
}

export interface SponsoredExitPlanOptions {
  userAccount?: ObsidionAccount
  useRawAmount?: boolean
  withdrawal: WithdrawalOptions
  proverTip?: bigint
}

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

export type VerifyTransferClaimsResult =
  | {
      ok: true
      event: {
        from: AztecAddress
        to: AztecAddress
        amount: bigint
        blockNumber: number
        requestId?: string
        senderTag?: string
        memo?: string
      }
    }
  | { ok: false; reason: "mismatch" | "not-yet-available" | "threw"; cause?: unknown }

export class TokenService extends ServiceContractBase {
  private tokenInfo?: Token
  private bridgeContract?: Promise<OxideTokenContract>
  private relayerUrl?: string
  private relayerHeaders?: Record<string, string>
  private relayerSenderAddress?: AztecAddress

  private constructor(
    wallet: ObsidionWallet,
    public account: Account,
    teeSigner?: RegisteredTeeSigner,
  ) {
    super(DEFAULT_CONTRACTS.oxideToken, wallet, undefined, undefined, undefined, teeSigner)
  }

  public static async create(
    wallet: ObsidionWallet,
    account: Account,
    contractAddress?: AztecAddress,
    teeSigner?: RegisteredTeeSigner,
    relayerUrl?: string,
    relayerHeaders?: Record<string, string>,
  ): Promise<TokenService> {
    const service = new TokenService(wallet, account, teeSigner)
    if (contractAddress) {
      service.contractAddress = contractAddress
    } else {
      try {
        const address = await service.getContractAddress()
        service.contractAddress = address
      } catch (error) {
        if (error instanceof OxideTupleUnresolvedError) throw error
      }
    }
    if (service.contractAddress) void bestEffort("unknown", service.requireBridgeContract())

    const holderAccount = (await wallet.getAccounts()).some((acc) =>
      acc.item.equals(account.getAddress()),
    )

    if (!holderAccount) {
      throw new Error("Account not found in wallet")
    }

    await service.ensureContractsRegistered()

    if (contractAddress) {
      await ensureContractRegisteredInPXE(wallet.pxe, wallet.node, contractAddress, () =>
        service.contractService.getArtifactForContract(
          DEFAULT_CONTRACTS.oxideToken,
          contractAddress,
          wallet,
        ),
      )
    }

    service.relayerUrl = relayerUrl
    service.relayerHeaders = relayerHeaders
    await service.ensureRelayerSenderRegistered()

    return service
  }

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

      const sender = AztecAddress.fromStringUnsafe(address)
      await this.wallet.registerSender(sender)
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

  public get tokenAddressOrNull(): AztecAddress | null {
    return this.contractAddress ?? null
  }

  public get metadata(): Token {
    if (!this.tokenInfo)
      throw new WalletError("invariant", `Token ${this.contractName} metadata not read`)
    return this.tokenInfo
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

  private loadBridgeContract(): Promise<OxideTokenContract> {
    if (!this.bridgeContract) {
      const load = this.getContract(this.requireTokenAddress()).then(
        (contract) => contract as OxideTokenContract,
      )
      this.bridgeContract = load
      load.catch(() => {
        if (this.bridgeContract === load) this.bridgeContract = undefined
      })
    }
    return this.bridgeContract
  }

  private async requireBridgeContract(): Promise<OxideTokenContract> {
    const contract = await this.loadBridgeContract()
    await this.wallet.ensureTokenImmutablesStored(
      this.contractService,
      contract.address,
      contract.artifact,
    )
    return contract
  }

  public async getTokenContract(): Promise<Contract> {
    return (await this.requireBridgeContract()) as unknown as Contract
  }

  public async claimSweptDeposit(params: {
    inboxIndex: bigint
    amount: bigint
    recipient: AztecAddress
    sharedSecretSalt: Fr
  }): Promise<void> {
    await this.requireBridgeContract()
    await this.wallet.atAnchor(() => this.storeSweptDeposit(params), { fresh: true })
  }

  public async storeSweptDeposit(
    params: Parameters<TokenService["claimSweptDeposit"]>[0],
  ): Promise<void> {
    const tokenContract = await this.requireBridgeContract()
    await tokenContract
      .withWallet(this.wallet)
      .methods.store_deposit(
        new Fr(params.inboxIndex),
        params.amount,
        params.recipient,
        params.sharedSecretSalt,
      )
      .simulate({ from: params.recipient })
  }

  public async ensureSweptDeposit(
    params: Parameters<TokenService["claimSweptDeposit"]>[0],
  ): Promise<void> {
    try {
      await this.claimSweptDeposit(params)
    } catch (error) {
      if (!isAlreadyClaimedDepositError(error)) throw error
    }
  }

  private async resolveDepositSpendMetadataFor(
    userAccount: Account,
    options?: { resolveDepositSpendMetadata?: DepositSpendMetadataResolver },
  ): Promise<DepositSpendMetadataResolver | undefined> {
    if (options?.resolveDepositSpendMetadata) return options.resolveDepositSpendMetadata
    if (userAccount instanceof ObsidionAccount)
      return userAccount.makeDepositSpendMetadataResolver()
    return undefined
  }

  public async getBalance(userAccount: Account = this.account): Promise<bigint> {
    try {
      const bridgeContract = await this.requireBridgeContract()
      const simulationResult = await bridgeContract.methods
        .balance_of(userAccount.getAddress())
        .simulate({
          from: userAccount.getAddress(),
        })
      return BigInt(simulationResult.result.toString())
    } catch (error) {
      throw new Error(`Failed to get private balance for ${this.requireTokenAddress()}: ${error}`)
    }
  }

  public async fetchTokenInformation(): Promise<Token> {
    if (this.tokenInfo) return this.tokenInfo
    const address = this.requireTokenAddress()
    const source = this.wallet.tokenImmutables
    if (!source) throw new Error(`No immutables source to read the metadata of token ${address}`)
    const { name, symbol, decimals } = await source(address)
    this.tokenInfo = { address: address.toString(), name, symbol, decimals }
    return this.tokenInfo
  }

  public async sendToken(
    recipient: AztecAddress,
    amount: string,
    options?: MethodOptions<{
      userAccount?: Account
      useRawAmount?: boolean
      resolveSpendMetadata?: SpendMetadataResolver
      resolveDepositSpendMetadata?: DepositSpendMetadataResolver
      requestId?: string
      senderTag?: string
      recipientTag?: string
      memo?: string
    }>,
  ) {
    this.assertPositiveAmount(amount, "Send")
    this.emitInit()

    const userAccount = options?.userAccount ?? this.account
    const useRawAmount = options?.useRawAmount ?? false

    const rawAmount = useRawAmount ? BigInt(amount) : await this.parseAmount(amount)

    const sendOptionsBase = await this.getSendOptions(userAccount.getAddress(), options)
    const sendOptions =
      options?.operationId !== undefined
        ? { ...sendOptionsBase, operationId: options.operationId }
        : sendOptionsBase

    const humanReadableAmount = await this.formatAmount(rawAmount)

    const resolveSpendMetadata = requireSpendMetadataResolver(
      options ?? {},
      "TokenService.sendToken",
    )
    const resolveDepositSpendMetadata = await this.resolveDepositSpendMetadataFor(
      userAccount,
      options,
    )

    const paymentMethod = sendOptions.fee?.paymentMethod

    return this.sendAndWait(
      async () => {
        const tokenContract = await this.getTokenContract()
        const { batchCall, sendOpts } = await buildTeeOperation(
          {
            wallet: this.wallet,
            node: this.wallet.node,
            paymentMethod,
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
                meta: buildTransferMetaForSend(options ?? {}),
              },
            ],
            buildOperationCall: (op, capsules) =>
              buildTokenOperationCall(tokenContract, op, capsules),
            resolveSpendMetadata,
            resolveDepositSpendMetadata,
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
        amount,
        humanReadableAmount,
        recipient,
      }: {
        txHash: string
        receipt: TxReceipt
        amount: bigint
        humanReadableAmount: string
        recipient: AztecAddress
      }) => {
        return {
          txHash,
          receipt,
          amount,
          humanReadableAmount,
          recipient: recipient.toString(),
        }
      },
      {
        sendOptions,
        profile: options?.profile,
        operationId: options?.operationId,
        kind: options?.kind,
        confirmGate: options?.confirmGate,
        silent: options?.silent,
      },
    )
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

    try {
      const { value: events } = await this.wallet.atAnchor(
        () =>
          this.wallet.getPrivateEvents<TransferEvent>(OxideTokenContract.events.Transfer, {
            contractAddress: this.requireTokenAddress(),
            txHash: claims.txHash,
            fromBlock: eventBlock,
            scopes: [claims.recipient],
          }),
        { fresh: true },
      )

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
          from: AztecAddress.fromStringUnsafe(match.event.from.toString()),
          to: AztecAddress.fromStringUnsafe(match.event.to.toString()),
          amount: BigInt(match.event.amount),
          blockNumber: match.metadata.l2BlockNumber,
          ...decodeTransferMeta(match.event.meta),
        },
      }
    } catch (cause) {
      return { ok: false, reason: "threw", cause }
    }
  }

  public async exitToL1Private(
    l1Recipient: EthAddress,
    amount: string,
    options: MethodOptions<{
      withdrawal: WithdrawalOptions
      proverTip?: bigint
      userAccount?: Account
      useRawAmount?: boolean
      resolveSpendMetadata?: SpendMetadataResolver
      resolveDepositSpendMetadata?: DepositSpendMetadataResolver
    }>,
  ) {
    await this.ensureContractsRegistered()

    const userAccount = options?.userAccount ?? this.account
    const useRawAmount = options?.useRawAmount ?? false

    const rawAmount = useRawAmount ? BigInt(amount) : await this.parseAmount(amount)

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

    const resolveSpendMetadata = requireSpendMetadataResolver(
      options ?? {},
      "TokenService.exitToL1Private",
    )
    const resolveDepositSpendMetadata = await this.resolveDepositSpendMetadataFor(
      userAccount,
      options,
    )

    const paymentMethod = sendOptions.fee?.paymentMethod

    return this.sendAndWait(
      async () => {
        const tokenContract = await this.getTokenContract()
        const planned = await planWithdrawal(
          this.wallet,
          this.contractService,
          tokenContract.address,
          {
            from: userAccount.getAddress(),
            recipient: l1Recipient,
            amount: rawAmount,
            proverTip: options.proverTip,
          },
          options.withdrawal,
        )
        const { batchCall, sendOpts } = await buildTeeOperation(
          {
            wallet: this.wallet,
            node: this.wallet.node,
            paymentMethod,
            operationId: options?.operationId,
            benchmarkFlow: options?.kind,
          },
          userAccount.getAddress(),
          {
            tokenContract,
            signer: this.getTeeSigner(),
            operations: [planned.operation],
            buildOperationCall: (op, capsules) =>
              buildTokenOperationCall(tokenContract, op, capsules),
            resolveSpendMetadata,
            resolveDepositSpendMetadata,
            additionalScopes: undefined,
            plainWithdrawal: planned.plainWithdrawal,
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
        confirmGate: options?.confirmGate,
        silent: options?.silent,
      },
    )
  }

  public async sendTokenSponsored(
    recipient: AztecAddress,
    amount: string,
    sponsor: ClaimSponsorContext,
    options?: MethodOptions<{
      userAccount?: ObsidionAccount
      useRawAmount?: boolean
      resolveSpendMetadata?: SpendMetadataResolver
      resolveDepositSpendMetadata?: DepositSpendMetadataResolver
      requestId?: string
      senderTag?: string
      recipientTag?: string
      memo?: string
      onTxHash?: TxHashCallback
      signal?: AbortSignal
      authwitNonce?: Fr
      preauthorized?: PreauthorizedIntents
    }>,
  ): Promise<{
    txHash: string
    blockNumber: number
    amount: bigint
    humanReadableAmount: string
    recipient: string
  }> {
    this.assertPositiveAmount(amount, "Send")
    await this.ensureContractsRegistered()

    const userAccount = options?.userAccount ?? this.account
    if (!(userAccount instanceof ObsidionAccount)) {
      throw new Error("sendTokenSponsored requires an ObsidionAccount user")
    }
    const user = userAccount.getAddress()
    const paying = sponsoredAccounts(sponsor, user)
    const rawAmount = options?.useRawAmount ? BigInt(amount) : await this.parseAmount(amount)

    this.emitInit()
    const humanReadableAmount = await this.formatAmount(rawAmount)

    const resolveSpendMetadata =
      options?.resolveSpendMetadata ?? (await userAccount.makeSpendMetadataResolver())
    const resolveDepositSpendMetadata = await this.resolveDepositSpendMetadataFor(
      userAccount,
      options,
    )

    const tokenContract = await this.getTokenContract()
    const fpcArtifact = await registerSponsorFpc(this.wallet, sponsor)
    const { chainId, version } = await chainInfoFields(this.wallet)

    const transferOp = sponsoredTransferOp(
      user,
      recipient,
      rawAmount,
      options?.authwitNonce ?? Fr.random(),
      options ?? {},
    )
    const intentHash = await computeAuthWitMessageHash(
      {
        caller: sponsor.fpcAddress,
        action: buildTokenOperationCall(tokenContract, transferOp, []),
      },
      { chainId, version },
    )
    options?.signal?.throwIfAborted()
    const authorized = options?.preauthorized
      ? await preauthorizedBatch(
          this.wallet,
          this.contractService,
          user,
          intentHash,
          options.preauthorized,
        )
      : await authorizeSponsoredBatch(
          this.wallet,
          this.contractService,
          sponsor,
          user,
          userAccount.getAuthProvider(),
          [intentHash],
          { chainId, version },
          options?.signal,
        )

    const op = await buildSponsoredTeeOperation(
      { wallet: this.wallet, node: this.wallet.node as never },
      {
        fpcAddress: sponsor.fpcAddress,
        fpcArtifact,
        railId: sponsor.railId,
        policy: sponsor.policy,
        ...paying.args,
        tokenContract,
        signer: this.getTeeSigner(),
        operations: [transferOp],
        buildOperationCall: (op, capsules) => buildTokenOperationCall(tokenContract, op, capsules),
        resolveSpendMetadata,
        resolveDepositSpendMetadata,
        operationClassWitnesses: [undefined],
        ...authorized,
        gate: sponsor.subscribe?.gate,
      },
    )

    const sent = await this.wallet.sendTx(op.payload, {
      from: NO_FROM,
      sendMessagesAs: user,
      additionalScopes: [...paying.scopes, ...op.sendOpts.additionalScopes],
      finalize: op.sendOpts.finalize,
      fee: op.sendOpts.fee,
      operationId: options?.operationId,
      kind: options?.kind ?? "send",
      confirmGate: options?.confirmGate,
      onTxHash: options?.onTxHash,
    })
    const receipt = (
      sent as { receipt?: { txHash?: { toString(): string }; blockNumber?: number } }
    ).receipt
    const txHash = receipt?.txHash?.toString()
    if (!txHash) throw new Error("sponsored transfer returned no tx hash")

    return {
      txHash,
      blockNumber: Number(receipt?.blockNumber ?? NaN),
      amount: rawAmount,
      humanReadableAmount,
      recipient: recipient.toString(),
    }
  }

  public async sponsoredTransferIntent(
    from: AztecAddress,
    recipient: AztecAddress,
    amount: bigint,
    sponsor: Pick<ClaimSponsorContext, "fpcAddress">,
    authwitNonce: Fr,
  ): Promise<Fr> {
    await this.ensureContractsRegistered()
    const tokenContract = await this.getTokenContract()
    const op = sponsoredTransferOp(from, recipient, amount, authwitNonce, {})
    return computeAuthWitMessageHash(
      { caller: sponsor.fpcAddress, action: buildTokenOperationCall(tokenContract, op, []) },
      await chainInfoFields(this.wallet),
    )
  }

  public async exitToL1PrivateSponsored(
    l1Recipient: EthAddress,
    amount: string,
    sponsor: ClaimSponsorContext,
    options: MethodOptions<{
      userAccount?: ObsidionAccount
      useRawAmount?: boolean
      resolveSpendMetadata?: SpendMetadataResolver
      resolveDepositSpendMetadata?: DepositSpendMetadataResolver
      withdrawal: WithdrawalOptions
      proverTip?: bigint
      onTxHash?: TxHashCallback
      alsoAuthorize?: Fr[]
      onAuthorized?: (batch: { intents: Fr[]; witness: AuthWitness }) => Promise<void>
    }>,
  ): Promise<{
    txHash: string
    blockNumber: number
    amount: bigint
    humanReadableAmount: string
    l1Recipient: string
  }> {
    const {
      userAccount,
      user,
      rawAmount,
      tokenContract,
      fpcArtifact,
      chainInfo,
      planned,
      intentHash,
    } = await this.planSponsoredExit(l1Recipient, amount, sponsor, options, Fr.random())
    const paying = sponsoredAccounts(sponsor, user)

    this.emitInit()
    const humanReadableAmount = await this.formatAmount(rawAmount)

    const resolveSpendMetadata =
      options?.resolveSpendMetadata ?? (await userAccount.makeSpendMetadataResolver())
    const resolveDepositSpendMetadata = await this.resolveDepositSpendMetadataFor(
      userAccount,
      options,
    )

    const withdrawOp: Operation = planned.operation
    const authorized = await authorizeSponsoredBatch(
      this.wallet,
      this.contractService,
      sponsor,
      user,
      userAccount.getAuthProvider(),
      [intentHash, ...(options.alsoAuthorize ?? [])],
      chainInfo,
    )
    await options.onAuthorized?.({
      intents: authorized.intentHashes,
      witness: authorized.combinedAuthWitness,
    })

    const op = await buildSponsoredTeeOperation(
      {
        wallet: this.wallet,
        node: this.wallet.node as never,
        operationId: options?.operationId,
        benchmarkFlow: "withdraw",
      },
      {
        fpcAddress: sponsor.fpcAddress,
        fpcArtifact,
        railId: sponsor.railId,
        policy: sponsor.policy,
        ...paying.args,
        tokenContract,
        signer: this.getTeeSigner(),
        operations: [withdrawOp],
        buildOperationCall: (op, capsules) => buildTokenOperationCall(tokenContract, op, capsules),
        resolveSpendMetadata,
        resolveDepositSpendMetadata,
        operationClassWitnesses: [undefined],
        ...authorized,
        plainWithdrawal: planned.plainWithdrawal,
        gate: sponsor.subscribe?.gate,
      },
    )

    const sent = await this.wallet.sendTx(op.payload, {
      from: NO_FROM,
      sendMessagesAs: user,
      additionalScopes: [...paying.scopes, ...op.sendOpts.additionalScopes],
      finalize: op.sendOpts.finalize,
      fee: op.sendOpts.fee,
      operationId: options?.operationId,
      kind: "withdraw",
      onTxHash: options?.onTxHash,
    })
    const receipt = (
      sent as { receipt?: { txHash?: { toString(): string }; blockNumber?: number } }
    ).receipt
    const txHash = receipt?.txHash?.toString()
    if (!txHash) throw new Error("sponsored exit returned no tx hash")

    return {
      txHash,
      blockNumber: Number(receipt?.blockNumber ?? NaN),
      amount: rawAmount,
      humanReadableAmount,
      l1Recipient: l1Recipient.toString(),
    }
  }

  private async planSponsoredExit(
    l1Recipient: EthAddress,
    amount: string,
    sponsor: ClaimSponsorContext,
    options: SponsoredExitPlanOptions,
    authwitNonce: Fr,
  ) {
    await this.ensureContractsRegistered()

    const userAccount = options.userAccount ?? this.account
    if (!(userAccount instanceof ObsidionAccount)) {
      throw new Error("exitToL1PrivateSponsored requires an ObsidionAccount user")
    }
    const user = userAccount.getAddress()
    const rawAmount = options.useRawAmount ? BigInt(amount) : await this.parseAmount(amount)
    const tokenContract = await this.getTokenContract()
    const fpcArtifact = await registerSponsorFpc(this.wallet, sponsor)
    const chainInfo = await chainInfoFields(this.wallet)
    const planned = await planWithdrawal(
      this.wallet,
      this.contractService,
      tokenContract.address,
      {
        from: user,
        recipient: l1Recipient,
        amount: rawAmount,
        proverTip: options.proverTip,
        authwitNonce,
      },
      options.withdrawal,
    )
    const intentHash = await computeAuthWitMessageHash(
      {
        caller: sponsor.fpcAddress,
        action: buildTokenOperationCall(tokenContract, planned.operation, []),
      },
      chainInfo,
    )
    return {
      userAccount,
      user,
      rawAmount,
      tokenContract,
      fpcArtifact,
      chainInfo,
      planned,
      intentHash,
    }
  }

  public async publishToken(
    immutables: OxideTokenImmutables,
    options?: { deployerAccount?: Account },
  ): Promise<OxideTokenContract> {
    await this.ensureContractsRegistered()
    const deployer = (options?.deployerAccount ?? this.account).getAddress()
    const artifact = await this.contractService.getArtifactForContract(this.contractName)
    const token = await publishAndLockOxideTokenWithArtifact(
      this.wallet,
      artifact,
      immutables,
      deployer,
    )

    const contract = OxideTokenContract.at(token.address, artifact, this.wallet)
    this.bridgeContract = Promise.resolve(contract)
    this.contractAddress = token.address
    const { name, symbol, decimals } = immutables
    this.tokenInfo = { address: token.address.toString(), name, symbol, decimals }
    await this.contractService.setContractAddress(this.contractName, token.address)
    return contract
  }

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

  private assertPositiveAmount(amount: string | number | bigint, operation: string): void {
    const numAmount = typeof amount === "bigint" ? amount : Number(amount)
    if (numAmount <= 0) {
      throw new Error(`${operation} amount must be greater than zero`)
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

  public async constructTransferCallAuthwit(
    amount: bigint,
    sender: AztecAddress,
    contractAddress: AztecAddress,
    meta: FieldLike[] = emptyTransferMeta(),
  ): Promise<AuthWitness> {
    const bridgeContract = await this.requireBridgeContract()

    const transferCall = bridgeContract.methods.transfer(sender, contractAddress, amount, meta, 0)

    const authwit = await this.wallet.createAuthWit(sender, {
      caller: contractAddress,
      call: await transferCall.getFunctionCall(),
    })

    return authwit
  }
}

export { DEFAULT_CONTRACTS }
