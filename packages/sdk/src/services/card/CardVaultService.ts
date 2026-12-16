import {
  Contract,
  type ContractFunctionInteraction,
  type SendInteractionOptions,
} from "@aztec-labs/aztec.js/contracts"
import { publishInstance } from "@aztec-labs/aztec.js/deployment"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import type { TxReceipt } from "@aztec-labs/aztec.js/tx"
import { type Account } from "@aztec-labs/aztec.js/account"
import type { ContractArtifact } from "@aztec-labs/stdlib/abi"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { ContractInitializationStatus } from "@aztec-labs/aztec.js/wallet"
import type { Capsule } from "@aztec-labs/stdlib/tx"
import type { FeePaymentMethod } from "@aztec-labs/aztec.js/fee"
import { DEFAULT_CONTRACTS, Network } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import type { RegisteredTeeSigner } from "@oxide/oxide-client/types.js"
import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import type {
  DepositSpendMetadataResolver,
  Operation,
  SpendMetadataResolver,
} from "../../oxide/index.js"
import { type MethodOptions, ServiceBase } from "../ServiceBase.js"
import { ObsidionFeeJuicePaymentMethod } from "../../feePaymentMethod/obsidion_feepayment_method.js"
import { buildTeeOperation, requireSpendMetadataResolver } from "../tee/teeOperation.js"
import { buildTokenOperationCall } from "../tee/tokenOperationCall.js"
import { buildTransferMetaForSend } from "../token/transferMeta.js"
import type { TokenService } from "../token/TokenService.js"
import {
  type CardVaultConstants,
  type CardVaultHandle,
  cardVaultHandle,
  cardVaultResolver,
  vaultConstructorArgs,
} from "./cardVaultKeys.js"

/** A signed record as the Vault takes it (interfaces.md 2). */
export interface VaultRecordArgs {
  card: bigint
  txn: bigint
  authTime: bigint
  debited: bigint
  credited: bigint
  revision: bigint
  sig: Uint8Array
  keySlot: number
}

/** A P-256 public key in the 128-bit halves the Vault takes. */
export interface VaultKeyArg {
  x_hi: bigint
  x_lo: bigint
  y_hi: bigint
  y_lo: bigint
}

export interface CardVaultSetup {
  /** The account address that becomes the cardholder. */
  cardholder: AztecAddress
  perTxn: bigint
  perDay: bigint
  /** The recovery key: the Vault accepts a new cardholder signed by it. */
  recovery: VaultKeyArg
}

/** A sent call: its hash once the node takes it, and its receipt once it is mined. */
export interface CardVaultSend {
  txHash: Promise<string>
  txPromise: Promise<{ txHash: string; receipt: TxReceipt }>
}

type VaultOptions = MethodOptions<{
  resolveSpendMetadata?: SpendMetadataResolver
  resolveDepositSpendMetadata?: DepositSpendMetadataResolver
}>

const bytes = (b: Uint8Array): number[] => Array.from(b)

/**
 * A deploy's calls as a batch member. The TEE batch only passes its unsigned calls on to
 * `BatchCall`, which takes an execution payload too, but its parameter type names the function call.
 */
const asInteraction = (calls: unknown): ContractFunctionInteraction =>
  calls as ContractFunctionInteraction

/**
 * Calls of the card Vault (design.md 2.3). The Vault's function names and argument lists come from
 * design.md; this class is the one place that names them. A call by the cardholder is sent from the
 * user's account with the Vault in scope. A call that moves the Vault's tokens runs as an outer call
 * of the token, as a paylink claim does, with spend metadata for the Vault's notes.
 */
export class CardVaultService extends ServiceBase {
  constructor(
    wallet: ObsidionWallet,
    private readonly user: Account,
    private readonly tokens: TokenService,
    private readonly artifact: ContractArtifact,
    private readonly constants: CardVaultConstants,
    teeSigner?: RegisteredTeeSigner,
  ) {
    super(wallet, teeSigner)
  }

  /** The Vault of one counter. */
  handle(seed: { index: number; secret: Fr; salt: Fr }): Promise<CardVaultHandle> {
    return cardVaultHandle(this.artifact, this.constants, seed)
  }

  /** Gives this PXE the Vault's keys, so it reads the Vault's notes and runs its private calls. */
  async register(vault: CardVaultHandle): Promise<void> {
    await this.wallet.registerContract(vault.instance, this.artifact, vault.secret)
    await this.wallet.registerSender(vault.address)
  }

  /** Whether the node holds the Vault's instance: the public functions need it. */
  async isPublished(vault: CardVaultHandle): Promise<boolean> {
    return (await this.wallet.node.getContract(vault.address)) !== undefined
  }

  /** Publishes the Vault's instance, in its own transaction. */
  async publishInstance(vault: CardVaultHandle, options?: VaultOptions) {
    return this.plain(vault, publishInstance(this.wallet, vault.instance), options)
  }

  /** Whether the Vault's constructor ran on chain. The Vault must be registered first. */
  async isDeployed(vault: CardVaultHandle): Promise<boolean> {
    const meta = await this.wallet.getContractMetadata(vault.address)
    return meta.initializationStatus === ContractInitializationStatus.INITIALIZED
  }

  private contract(vault: CardVaultHandle): Contract {
    return Contract.at(vault.address, this.artifact, this.wallet)
  }

  /**
   * The SponsorFPC the network's profile publishes, as the fee payer. The wallet has no default one,
   * and ClaimFPC does not fit: it calls the Vault itself, and the Vault takes its calls from the
   * cardholder only. A sponsor anyone can drain never pays on mainnet, so there the card is
   * unavailable until its fees have an owner.
   */
  private async feePaymentMethod(): Promise<FeePaymentMethod> {
    const { contractService } = this.wallet
    const { address } = await contractService.getContractRecord(DEFAULT_CONTRACTS.sponsorFPC)
    if (!address || contractService.getNetwork() === Network.MAINNET)
      throw new WalletError("card.vaultUnavailable", "no SponsorFPC pays for Vault transactions")
    await contractService.registerContractWithAddress(address, DEFAULT_CONTRACTS.sponsorFPC)
    return new ObsidionFeeJuicePaymentMethod(address, await this.wallet.getGasSettings())
  }

  private async sendOptions(vault: CardVaultHandle, options?: VaultOptions) {
    const base: SendInteractionOptions = options?.sendOptions ?? {
      from: this.user.getAddress(),
      fee: { paymentMethod: await this.feePaymentMethod() },
    }
    return {
      ...base,
      from: this.user.getAddress(),
      additionalScopes: [...(base.additionalScopes ?? []), vault.address],
    }
  }

  /** Sends one call of the cardholder that moves no tokens. */
  private async plain(
    vault: CardVaultHandle,
    interaction: ContractFunctionInteraction,
    options?: VaultOptions,
  ): Promise<CardVaultSend> {
    const sendOptions = await this.sendOptions(vault, options)
    return this.sendAndWait(
      async () => ({ interaction }),
      ({ txHash, receipt }) => ({ txHash, receipt }),
      { ...options, sendOptions },
    )
  }

  /**
   * One TEE batch: `operations` and the calls that need no capsules. The enclave signs the notes the
   * batch spends: the user's, the Vault's, or both.
   */
  private async tee(
    vault: CardVaultHandle,
    operations: Operation[],
    unsigned: ContractFunctionInteraction[],
    options?: VaultOptions,
  ): Promise<CardVaultSend> {
    const sendOptions = await this.sendOptions(vault, options)
    const user = this.user.getAddress()
    const paymentMethod = sendOptions.fee?.paymentMethod
    const resolveSpendMetadata = cardVaultResolver(
      vault,
      requireSpendMetadataResolver(options ?? {}, "CardVaultService"),
    )
    const tokenContract = await this.tokens.getTokenContract()
    return this.sendAndWait(
      async () => {
        const { batchCall, sendOpts } = await buildTeeOperation(
          {
            wallet: this.wallet,
            node: this.wallet.node,
            paymentMethod,
            operationId: options?.operationId,
            benchmarkFlow: options?.kind,
          },
          user,
          {
            tokenContract,
            signer: this.getTeeSigner(),
            operations,
            buildOperationCall: (op: Operation, capsules: Capsule[]) =>
              op.kind === "outerCall"
                ? op.interaction.with({ capsules, authWitnesses: op.authwits ?? [] })
                : buildTokenOperationCall(tokenContract, op, capsules),
            teeUnsignedInteractions: unsigned,
            resolveSpendMetadata,
            resolveDepositSpendMetadata: options?.resolveDepositSpendMetadata,
            additionalScopes: [vault.address],
          },
        )
        return { interaction: batchCall, sendOpts }
      },
      ({ txHash, receipt }) => ({ txHash, receipt }),
      { ...options, sendOptions },
    )
  }

  private transferToVault(vault: CardVaultHandle, amount: bigint): Operation {
    return {
      kind: "transfer",
      from: this.user.getAddress(),
      to: vault.address,
      amount,
      meta: buildTransferMetaForSend({}),
    }
  }

  /**
   * Deploys the Vault, sets it up and moves `amount` from the user's balance into it, in one
   * transaction [B-UFR-2].
   */
  async createAndFund(
    vault: CardVaultHandle,
    setup: CardVaultSetup,
    amount: bigint,
    options?: VaultOptions,
  ) {
    await this.register(vault)
    const deploy = Contract.deploy(
      this.wallet,
      this.artifact,
      vaultConstructorArgs(this.constants),
      "constructor",
      {
        salt: vault.instance.salt,
        universalDeploy: true,
        publicKeys: vault.instance.publicKeys,
      },
    )
    const contract = this.contract(vault)
    const setupCall = contract.methods.setup!(
      setup.cardholder,
      setup.perTxn,
      setup.perDay,
      setup.recovery,
    )
    // The program published the Vault's class, and the account entrypoint takes five calls: the
    // instance is published in its own transaction, before the first card is added.
    const deployCalls = await deploy.request({
      skipClassPublication: true,
      skipInstancePublication: true,
    })
    return this.tee(
      vault,
      [this.transferToVault(vault, amount)],
      [asInteraction(deployCalls), setupCall],
      options,
    )
  }

  /** Moves `amount` from the user's balance into an existing Vault. */
  addFunds(vault: CardVaultHandle, amount: bigint, options?: VaultOptions) {
    return this.tee(vault, [this.transferToVault(vault, amount)], [], options)
  }

  setCaps(vault: CardVaultHandle, perTxn: bigint, perDay: bigint, options?: VaultOptions) {
    return this.plain(vault, this.contract(vault).methods.set_caps!(perTxn, perDay), options)
  }

  addCard(vault: CardVaultHandle, cardHash: bigint, options?: VaultOptions) {
    return this.plain(vault, this.contract(vault).methods.add_card!(cardHash), options)
  }

  setCardholder(vault: CardVaultHandle, next: AztecAddress, options?: VaultOptions) {
    return this.plain(vault, this.contract(vault).methods.set_cardholder!(next), options)
  }

  /** Adds a card on the Card System's co-signature, and retires the card it replaces. */
  addCardCosigned(
    vault: CardVaultHandle,
    cosign: {
      cardHash: bigint
      retire: bigint
      nonce: bigint
      expiry: bigint
      keySlot: number
      sig: Uint8Array
    },
    options?: VaultOptions,
  ) {
    const call = this.contract(vault).methods.add_card_cosigned!(
      cosign.cardHash,
      cosign.retire,
      cosign.nonce,
      cosign.expiry,
      cosign.keySlot,
      bytes(cosign.sig),
    )
    return this.plain(vault, call, options)
  }

  /**
   * Moves the Vault to a new cardholder on the recovery key's signature: for a user who lost every
   * passkey. The change waits for its delay, as `set_cardholder` does.
   */
  recover(
    vault: CardVaultHandle,
    input: { newCardholder: AztecAddress; nonce: bigint; expiry: bigint; sig: Uint8Array },
    options?: VaultOptions,
  ) {
    const call = this.contract(vault).methods.recover!(
      input.newCardholder,
      input.nonce,
      input.expiry,
      bytes(input.sig),
    )
    return this.plain(vault, call, options)
  }

  /** Starts an independent withdrawal: the Vault pays out after the exit delay. */
  requestExit(
    vault: CardVaultHandle,
    amount: bigint,
    cards: readonly bigint[],
    options?: VaultOptions,
  ) {
    // The Vault retires each listed card at the request's recorded time. It cannot list its own cards, so the
    // caller passes every card of the Vault, up to 8, padded with zero.
    if (cards.length > 8) throw new Error("a Vault exit takes at most 8 cards")
    const list = [...cards, ...Array<bigint>(8 - cards.length).fill(0n)]
    return this.plain(vault, this.contract(vault).methods.request_exit!(amount, list), options)
  }

  /** A fast withdrawal on the Card System's co-signature. One call moves at most one token note. */
  withdraw(
    vault: CardVaultHandle,
    cosign: { amount: bigint; nonce: bigint; expiry: bigint; keySlot: number; sig: Uint8Array },
    options?: VaultOptions,
  ) {
    const call = this.contract(vault).methods.withdraw!(
      cosign.amount,
      cosign.nonce,
      cosign.expiry,
      cosign.keySlot,
      bytes(cosign.sig),
    )
    return this.tee(vault, [{ kind: "outerCall", interaction: call }], [], options)
  }

  /** The payout of an independent withdrawal, after its delay. */
  exitPayout(vault: CardVaultHandle, amount: bigint, options?: VaultOptions) {
    const call = this.contract(vault).methods.exit_payout!(amount)
    return this.tee(vault, [{ kind: "outerCall", interaction: call }], [], options)
  }

  /**
   * Repays a shortfall once its 35 days are over: puts `deposit` into the Vault, then pays the
   * record's debit, at most `limit`.
   */
  repay(
    vault: CardVaultHandle,
    record: VaultRecordArgs,
    limit: bigint,
    deposit: bigint,
    options?: VaultOptions,
  ) {
    const call = this.contract(vault).methods.repay!(
      recordArg(record),
      bytes(record.sig),
      record.keySlot,
      limit,
    )
    const operations: Operation[] = [{ kind: "outerCall", interaction: call }]
    if (deposit > 0n) operations.unshift(this.transferToVault(vault, deposit))
    return this.tee(vault, operations, [], options)
  }

  /** The most one token note can hold: a transfer or withdrawal moves at most this. */
  async maxNoteAmount(): Promise<bigint | undefined> {
    const source = this.wallet.tokenImmutables
    if (!source) return undefined
    return (await source(this.tokens.tokenAddress)).maxNoteAmount
  }

  /** The Vault's cardholder state, read from its private notes. */
  async readCardholder(vault: CardVaultHandle): Promise<CardholderView> {
    const raw = await this.view(vault, "view_cardholder")
    return {
      current: String(field(raw, "current")),
      next: optionalAddress(field(raw, "next")),
      nextFrom: toBigint(field(raw, "next_from")),
    }
  }

  /** The Vault's independent withdrawal request, if any. */
  async readExit(vault: CardVaultHandle): Promise<ExitView | undefined> {
    const raw = await this.view(vault, "view_exit")
    const amount = toBigint(field(raw, "amount"))
    if (amount === 0n) return undefined
    return {
      amount,
      recordedAt: toBigint(field(raw, "recorded_at")),
      payoutAt: toBigint(field(raw, "payout_at")),
      paidOut: toBigint(field(raw, "paid_out")),
    }
  }

  private async view(vault: CardVaultHandle, name: "view_cardholder" | "view_exit"): Promise<unknown> {
    const { result } = await this.contract(vault).methods[name]!().simulate({
      from: this.user.getAddress(),
      additionalScopes: [vault.address],
    })
    return result
  }
}

/** The cardholder of a Vault, and a change that waits for its delay. */
export interface CardholderView {
  current: string
  next: string | undefined
  /** Unix seconds when `next` applies; 0 when none is pending. */
  nextFrom: bigint
}

export interface ExitView {
  amount: bigint
  recordedAt: bigint
  payoutAt: bigint
  paidOut: bigint
}

const field = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>)[name] : undefined

const toBigint = (value: unknown): bigint =>
  typeof value === "bigint" ? value : value === undefined ? 0n : BigInt(String(value))

const optionalAddress = (value: unknown): string | undefined => {
  const text = value === undefined ? "" : String(value)
  return /^0x0*$/.test(text) || text === "" ? undefined : text
}

/** The Noir `Record` struct as call arguments. */
const recordArg = (r: VaultRecordArgs) => ({
  version: 1,
  card: r.card,
  txn: r.txn,
  auth_time: r.authTime,
  debited: r.debited,
  credited: r.credited,
  revision: r.revision,
})
