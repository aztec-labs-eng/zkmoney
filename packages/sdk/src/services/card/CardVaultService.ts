import { Contract, type ContractFunctionInteraction, type DeployMethod } from "@aztec-labs/aztec.js/contracts"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import type { TxReceipt } from "@aztec-labs/aztec.js/tx"
import { type Account } from "@aztec-labs/aztec.js/account"
import type { ContractArtifact } from "@aztec-labs/stdlib/abi"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { ContractInitializationStatus } from "@aztec-labs/aztec.js/wallet"
import type { Capsule } from "@aztec-labs/stdlib/tx"
import type { RegisteredTeeSigner } from "@oxide/oxide-client/types.js"
import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import type {
  DepositSpendMetadataResolver,
  Operation,
  SpendMetadataResolver,
} from "../../oxide/index.js"
import { type MethodOptions, ServiceBase } from "../ServiceBase.js"
import { resolveFeePaymentMethod } from "../helpers/feeResolution.js"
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
  issuedAt: bigint
  sig: Uint8Array
  keySlot: number
}

export interface CardVaultSetup {
  /** The account address that becomes the cardholder. */
  cardholder: AztecAddress
  perTxn: bigint
  perDay: bigint
}

type VaultOptions = MethodOptions<{
  resolveSpendMetadata?: SpendMetadataResolver
  resolveDepositSpendMetadata?: DepositSpendMetadataResolver
}>

const bytes = (b: Uint8Array): number[] => Array.from(b)

/**
 * A deploy as a batch member. The TEE batch only passes its unsigned calls on to `BatchCall`, which
 * takes any contract interaction, but its parameter type names the function call.
 */
const asInteraction = (deploy: DeployMethod): ContractFunctionInteraction =>
  deploy as unknown as ContractFunctionInteraction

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

  /** Whether the Vault's constructor ran on chain. The Vault must be registered first. */
  async isDeployed(vault: CardVaultHandle): Promise<boolean> {
    const meta = await this.wallet.getContractMetadata(vault.address)
    return meta.initializationStatus === ContractInitializationStatus.INITIALIZED
  }

  private contract(vault: CardVaultHandle): Contract {
    return Contract.at(vault.address, this.artifact, this.wallet)
  }

  private async sendOptions(vault: CardVaultHandle, options?: VaultOptions) {
    const base = await this.getSendOptions(this.user.getAddress(), options)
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
  ): Promise<{ txHash: string; receipt: TxReceipt }> {
    const sendOptions = await this.sendOptions(vault, options)
    const { txPromise } = this.sendAndWait(
      async () => ({ interaction }),
      ({ txHash, receipt }) => ({ txHash, receipt }),
      { ...options, sendOptions },
    )
    return txPromise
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
  ): Promise<{ txHash: string; receipt: TxReceipt }> {
    const sendOptions = await this.sendOptions(vault, options)
    const user = this.user.getAddress()
    const paymentMethod = await resolveFeePaymentMethod(options, undefined, this.wallet, user)
    const resolveSpendMetadata = cardVaultResolver(
      vault,
      requireSpendMetadataResolver(options ?? {}, "CardVaultService"),
    )
    const tokenContract = await this.tokens.getTokenContract()
    const { txPromise } = this.sendAndWait(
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
    return txPromise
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
      undefined,
      {
        salt: vault.instance.salt,
        universalDeploy: true,
        publicKeys: vault.instance.publicKeys,
      },
    )
    const contract = this.contract(vault)
    const setupCall = contract.methods.setup!(setup.cardholder, setup.perTxn, setup.perDay)
    return this.tee(
      vault,
      [this.transferToVault(vault, amount)],
      [asInteraction(deploy), setupCall],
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

  /** Adds a card, and retires another, on the Card System's co-signature. */
  addCardCosigned(
    vault: CardVaultHandle,
    cosign: { cardHash: bigint; retire: bigint; nonce: bigint; expiry: bigint; sig: Uint8Array },
    options?: VaultOptions,
  ) {
    const call = this.contract(vault).methods.add_card_cosigned!(
      cosign.cardHash,
      cosign.retire,
      cosign.nonce,
      cosign.expiry,
      bytes(cosign.sig),
    )
    return this.plain(vault, call, options)
  }

  /** Starts an independent withdrawal: the Vault pays out after the exit delay. */
  requestExit(vault: CardVaultHandle, amount: bigint, options?: VaultOptions) {
    return this.plain(vault, this.contract(vault).methods.request_exit!(amount), options)
  }

  /** A fast withdrawal on the Card System's co-signature. */
  withdraw(
    vault: CardVaultHandle,
    cosign: { amount: bigint; nonce: bigint; expiry: bigint; sig: Uint8Array },
    options?: VaultOptions,
  ) {
    const call = this.contract(vault).methods.withdraw!(
      cosign.amount,
      cosign.nonce,
      cosign.expiry,
      bytes(cosign.sig),
    )
    return this.tee(vault, [{ kind: "outerCall", interaction: call }], [], options)
  }

  /** The payout of an independent withdrawal, after its delay. */
  exitPayout(vault: CardVaultHandle, amount: bigint, options?: VaultOptions) {
    const call = this.contract(vault).methods.exit_payout!(amount)
    return this.tee(vault, [{ kind: "outerCall", interaction: call }], [], options)
  }

  /** Repays a shortfall: puts `deposit` into the Vault, then pays the record's debit. */
  repay(
    vault: CardVaultHandle,
    record: VaultRecordArgs,
    amount: bigint,
    deposit: bigint,
    options?: VaultOptions,
  ) {
    const call = this.contract(vault).methods.repay!(
      {
        version: 1,
        card: record.card,
        txn: record.txn,
        auth_time: record.authTime,
        debited: record.debited,
        credited: record.credited,
        issued_at: record.issuedAt,
      },
      bytes(record.sig),
      record.keySlot,
      amount,
    )
    const operations: Operation[] = [{ kind: "outerCall", interaction: call }]
    if (deposit > 0n) operations.unshift(this.transferToVault(vault, deposit))
    return this.tee(vault, operations, [], options)
  }
}
