/**
 * The user's Card System Vaults, driven through the wallet: find them from the MSK, read them, and
 * send each Vault call through the wallet's PXE and the Oxide two-pass token flow, as the paylink
 * escrow does. The Vault is a contract-owned note holder, like an escrow, with its keys derived
 * from the MSK, so this wallet signs for it in full.
 */
import { Contract, type ContractFunctionInteraction } from "@aztec-labs/aztec.js/contracts"
import type { AuthWitness } from "@aztec-labs/aztec.js/authorization"
import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { ContractArtifact } from "@aztec-labs/aztec.js/abi"
import { deriveKeys } from "@aztec-labs/aztec.js/keys"
import {
  CompleteAddress,
  type ContractInstanceWithAddress,
  computePartialAddress,
} from "@aztec-labs/stdlib/contract"
import type { Point } from "@aztec-labs/foundation/curves/grumpkin"
import type { RegisteredTeeSigner } from "@oxide/oxide-client/types.js"
import type {
  SpendMetadata,
  SpendMetadataResolver,
} from "@oxide/oxide-client/token_operations_collector.js"
import type { DepositSpendMetadataResolver } from "../oxide/index.js"
import { emptyTransferMeta } from "@obsidion/core/constants"
import type { ObsidionWallet } from "../obsidion/ObsidionWallet.js"
import { ServiceBase, type BaseServiceMethodOptions } from "../services/ServiceBase.js"
import { buildOperationCall } from "../services/paylink/claim/paylinkClaimSubmit.js"
import { resolveFeePaymentMethod } from "../services/helpers/feeResolution.js"
import { buildTeeOperation } from "../services/tee/teeOperation.js"
import type { Operation } from "../oxide/index.js"
import { recoveryKey, publicKeyOf, vaultSecrets } from "./cardKeys.js"
import { cosignatureLimbs, type CosignatureBody } from "./cosignature.js"
import { loadVaultArtifact, vaultInstance } from "./vaultInstance.js"
import { splitAmount } from "./splitAmount.js"
import {
  PAGE,
  items,
  toVaultView,
  type BoundedVec,
  type Rec,
  type VaultView,
} from "./vaultView.js"

/**
 * The account that controls the Vaults. An `ObsidionAccount` is one; a sandbox test gives a test
 * account with the resolvers of its token harness.
 */
export interface CardAccount {
  getAddress(): AztecAddress
  makeSpendMetadataResolver(): Promise<SpendMetadataResolver>
  makeDepositSpendMetadataResolver(): Promise<DepositSpendMetadataResolver>
}

/** The token the Vaults hold: a `TokenService` is one. */
export interface CardToken {
  readonly tokenAddress: AztecAddress
  getTokenContract(): Promise<Contract>
}

/** The Card System contracts every Vault names. */
export type CardSystemConfig = {
  batcher: AztecAddress
  signerRegistry: AztecAddress
  cosignerRegistry: AztecAddress
  /** The token's `max_note_amount`: the most one Vault call moves. */
  maxNote: bigint
  /**
   * The Card System accounts that send token notes to the Vault, such as a card credit. The token
   * tags each note with its sender, so this wallet finds those notes only when it knows the sender.
   */
  senders?: AztecAddress[]
}

/** One Vault of the account, registered in the wallet's PXE. */
export type VaultHandle = {
  index: number
  secretKey: Fr
  salt: Fr
  instance: ContractInstanceWithAddress
  address: AztecAddress
  contract: Contract
  completeAddress: CompleteAddress
}

/** The id of a sent transaction and the wait for its receipt. */
export type VaultSend = {
  txHash: Promise<string>
  txPromise: Promise<{ txHash: string; receipt: unknown }>
}

/** A Vault call and the authwits of the token transfers it makes. */
type TokenCall = { interaction: ContractFunctionInteraction; authwits: AuthWitness[] }

/** The Vault's first call. `recovery` is the public key of the account's recovery key. */
export type VaultInit = {
  salt: Fr
  recovery: Point
  perTx: bigint
  perDay: bigint
  images: Fr[]
  card: Fr
}

const pad4 = (images: Fr[]): Fr[] => [...images, Fr.ZERO, Fr.ZERO, Fr.ZERO, Fr.ZERO].slice(0, 4)

export class CardVaultService extends ServiceBase {
  private readonly vaults = new Map<number, Promise<VaultHandle>>()

  constructor(
    wallet: ObsidionWallet,
    private readonly account: CardAccount,
    private readonly tokenService: CardToken,
    teeSigner: RegisteredTeeSigner,
    private readonly msk: Fr,
    private readonly config: CardSystemConfig,
  ) {
    super(wallet, teeSigner)
  }

  // ------------------------------------------------------------------ find

  /** Vault `index`: derived from the MSK and registered in the PXE with its secret key, once. */
  vault(index: number): Promise<VaultHandle> {
    let known = this.vaults.get(index)
    if (!known) {
      known = this.register(index)
      known.catch(() => this.vaults.delete(index))
      this.vaults.set(index, known)
    }
    return known
  }

  private async register(index: number): Promise<VaultHandle> {
    const artifact = await loadVaultArtifact()
    const { secretKey, salt } = await vaultSecrets(this.msk, index)
    const instance = await vaultInstance(secretKey, salt, artifact)
    await this.wallet.registerContract(instance, artifact, secretKey)
    // The Vault tags its own notes, so it is its own sender; the PXE skips it as a local account.
    await this.wallet.registerSender(instance.address)
    for (const sender of this.config.senders ?? []) await this.wallet.registerSender(sender)
    const { publicKeys } = await deriveKeys(secretKey)
    return {
      index,
      secretKey,
      salt,
      instance,
      address: instance.address,
      contract: Contract.at(instance.address, artifact, this.wallet),
      completeAddress: await CompleteAddress.create(
        instance.address,
        publicKeys,
        await computePartialAddress(instance),
      ),
    }
  }

  /**
   * Whether `Vault.init` ran: the Vault's controller note exists. Its read stops when the Vault
   * has none, so a read that stops reads as no Vault. The PXE syncs the Vault's notes from the
   * chain, with the Vault's keys the MSK gave it.
   */
  async isInitialized(index: number): Promise<boolean> {
    const vault = await this.vault(index)
    try {
      await this.view<Rec>(vault, vault.contract.methods.controller_note!())
      return true
    } catch {
      return false
    }
  }

  /**
   * The account's Vaults, found from the MSK on chain alone. The Vaults are made in order, so the
   * search stops at the first index with no Vault.
   */
  async findVaults(limit = 16): Promise<VaultHandle[]> {
    const found: VaultHandle[] = []
    for (let index = 0; index < limit && (await this.isInitialized(index)); index++) {
      found.push(await this.vault(index))
    }
    return found
  }

  // ------------------------------------------------------------------ read

  private view<T>(vault: VaultHandle, call: ContractFunctionInteraction): Promise<T> {
    return call
      .simulate({ from: this.account.getAddress(), additionalScopes: [vault.address] })
      .then((out: { result: T }) => out.result)
  }

  /** Reads every page of a paged Vault view. */
  private async pages(
    vault: VaultHandle,
    view: (offset: number) => ContractFunctionInteraction,
  ): Promise<Rec[]> {
    const out: Rec[] = []
    for (let offset = 0; ; offset += PAGE) {
      const page = items(await this.view<BoundedVec<Rec>>(vault, view(offset)))
      out.push(...page)
      if (page.length < PAGE) return out
    }
  }

  async read(vault: VaultHandle): Promise<VaultView> {
    const m = vault.contract.methods
    const [credit, deposits, repayments, caps, cards, images, requests, controller] =
      await Promise.all([
        this.view<bigint>(vault, m.credit_amount!()),
        this.pages(vault, (o) => m.deposit_notes!(o)),
        this.pages(vault, (o) => m.repayment_notes!(o)),
        this.pages(vault, (o) => m.caps_notes!(o)),
        this.pages(vault, (o) => m.card_notes!(o)),
        this.pages(vault, (o) => m.image_notes!(o)),
        this.pages(vault, (o) => m.request_notes!(o)),
        this.view<Rec>(vault, m.controller_note!()),
      ])
    return toVaultView({
      credit,
      deposits,
      repayments,
      caps,
      cards,
      images,
      requests,
      controller,
    })
  }

  // ------------------------------------------------------------------ calls

  /** Sets the Vault up. It runs once, so the account makes one Vault per index. */
  init(vault: VaultHandle, args: VaultInit, options?: BaseServiceMethodOptions): Promise<VaultSend> {
    const config = {
      token: this.tokenAddress(),
      batcher: this.config.batcher,
      signer_registry: this.config.signerRegistry,
      cosigner_registry: this.config.cosignerRegistry,
      salt: args.salt,
      recovery_x: args.recovery.x,
      recovery_y: args.recovery.y,
      max_note: this.config.maxNote,
    }
    return this.sendPlain(
      vault,
      vault.contract.methods.init!(
        config,
        this.account.getAddress(),
        args.perTx,
        args.perDay,
        pad4(args.images),
        args.card,
      ),
      options,
    )
  }

  /**
   * Moves `amount` from the account into the Vault in one transaction: one `deposit` call for each
   * `maxNote` of it, each with the authwit of its token transfer.
   */
  async deposit(
    vault: VaultHandle,
    amount: bigint,
    options?: BaseServiceMethodOptions,
  ): Promise<VaultSend> {
    const parts = splitAmount(amount, this.config.maxNote)
    const calls: TokenCall[] = []
    for (const part of parts) {
      calls.push(
        await this.pullCall(vault, vault.address, part, (nonce) =>
          vault.contract.methods.deposit!(part, nonce),
        ),
      )
    }
    return this.sendWithToken(vault, calls, options)
  }

  /** Pays a shortfall from the account to the Batcher, recorded on the Vault. */
  async repay(
    vault: VaultHandle,
    amount: bigint,
    options?: BaseServiceMethodOptions,
  ): Promise<VaultSend> {
    const call = await this.pullCall(vault, this.config.batcher, amount, (nonce) =>
      vault.contract.methods.repay!(amount, nonce),
    )
    return this.sendWithToken(vault, [call], options)
  }

  /** A fast withdrawal of deposited funds, with the co-signature the Vault API gave. */
  withdrawCosigned(
    vault: VaultHandle,
    cosign: { amount: bigint; expiry: bigint; nonce: bigint; signature: CosignatureBody },
    options?: BaseServiceMethodOptions,
  ): Promise<VaultSend> {
    if (cosign.amount > this.config.maxNote) {
      throw new Error("The withdrawal is above the note limit: ask for a smaller amount")
    }
    return this.sendWithToken(
      vault,
      [
        {
          interaction: vault.contract.methods.withdraw_cosigned!(
            cosign.amount,
            cosign.expiry,
            new Fr(cosign.nonce),
            cosignatureLimbs(cosign.signature),
          ),
          authwits: [],
        },
      ],
      options,
    )
  }

  requestWithdrawal(
    vault: VaultHandle,
    amount: bigint,
    options?: BaseServiceMethodOptions,
  ): Promise<VaultSend> {
    return this.sendPlain(vault, vault.contract.methods.request_withdrawal!(amount), options)
  }

  /** Pays a due independent withdrawal request, at most one note's amount per call. */
  executeWithdrawal(vault: VaultHandle, options?: BaseServiceMethodOptions): Promise<VaultSend> {
    return this.sendWithToken(
      vault,
      [{ interaction: vault.contract.methods.execute_withdrawal!(), authwits: [] }],
      options,
    )
  }

  setCaps(
    vault: VaultHandle,
    perTx: bigint,
    perDay: bigint,
    options?: BaseServiceMethodOptions,
  ): Promise<VaultSend> {
    return this.sendPlain(vault, vault.contract.methods.set_caps!(perTx, perDay), options)
  }

  replaceCard(
    vault: VaultHandle,
    oldCard: Fr,
    newCard: Fr,
    options?: BaseServiceMethodOptions,
  ): Promise<VaultSend> {
    return this.sendPlain(vault, vault.contract.methods.replace_card!(oldCard, newCard), options)
  }

  addCard(vault: VaultHandle, card: Fr, options?: BaseServiceMethodOptions): Promise<VaultSend> {
    return this.sendPlain(vault, vault.contract.methods.add_card!(card), options)
  }

  /** The public key of the account's recovery key, which `init` stores. */
  async recoveryPublicKey(): Promise<Point> {
    return publicKeyOf(await recoveryKey(this.msk))
  }

  // ------------------------------------------------------------------ sending

  private tokenAddress(): AztecAddress {
    return this.tokenService.tokenAddress
  }

  /**
   * A Vault call that pulls `amount` of the account's tokens to `to`, with the authwit of that
   * token transfer. The nonce ties the call to its witness.
   */
  private async pullCall(
    vault: VaultHandle,
    to: AztecAddress,
    amount: bigint,
    call: (nonce: Fr) => ContractFunctionInteraction,
  ): Promise<TokenCall> {
    const nonce = Fr.random()
    const sender = this.account.getAddress()
    const token = await this.tokenService.getTokenContract()
    const transfer = token.methods.transfer!(sender, to, amount, emptyTransferMeta(), nonce)
    const witness = await this.wallet.createAuthWit(sender, {
      caller: vault.address,
      call: await transfer.getFunctionCall(),
    })
    return { interaction: call(nonce), authwits: [witness] }
  }

  /** The spend metadata of a note the account or the Vault owns, for the enclave to attest. */
  private spendMetadata(vault: VaultHandle, user: SpendMetadataResolver): SpendMetadataResolver {
    return async (nullified): Promise<SpendMetadata> => {
      if (nullified.owner.equals(this.account.getAddress())) return user(nullified)
      if (!nullified.owner.equals(vault.address)) {
        throw new Error(
          `Unexpected nullified note owner ${nullified.owner.toString()}: only the account and Vault ${vault.address.toString()} are known`,
        )
      }
      return {
        creationTxHash: nullified.creationTxHash,
        ownerAddressPreimage: vault.completeAddress,
        masterNullifierHidingKey: (await deriveKeys(vault.secretKey)).masterNullifierHidingSecretKey,
      }
    }
  }

  /** A transaction whose calls move tokens: each rides the TEE two-pass flow as an `outerCall`. */
  private async sendWithToken(
    vault: VaultHandle,
    calls: TokenCall[],
    options?: BaseServiceMethodOptions,
  ): Promise<VaultSend> {
    const sender = this.account.getAddress()
    const sendOptions = options?.sendOptions ?? (await this.getSendOptions(sender, options))
    const paymentMethod = await resolveFeePaymentMethod(
      { sendOptions },
      undefined,
      this.wallet,
      sender,
    )
    const tokenContract = await this.tokenService.getTokenContract()
    const operations: Operation[] = calls.map((c) => ({
      kind: "outerCall",
      interaction: c.interaction,
      authwits: c.authwits,
      additionalScopes: [vault.address],
    }))
    const { batchCall, sendOpts } = await buildTeeOperation(
      {
        wallet: this.wallet,
        node: this.wallet.node,
        paymentMethod,
        operationId: options?.operationId,
        benchmarkFlow: options?.kind,
      },
      sender,
      {
        tokenContract,
        signer: this.getTeeSigner(),
        operations,
        buildOperationCall,
        resolveSpendMetadata: this.spendMetadata(
          vault,
          await this.account.makeSpendMetadataResolver(),
        ),
        resolveDepositSpendMetadata: await this.account.makeDepositSpendMetadataResolver(),
      },
    )
    return this.sendAndWait(
      async () => ({ interaction: batchCall, sendOpts }),
      ({ txHash, receipt }) => ({ txHash, receipt }),
      {
        ...options,
        sendOptions: { ...sendOptions, from: sender, additionalScopes: [vault.address] },
      },
    )
  }

  /** A transaction with no token call: a plain send that the Vault's notes alone change. */
  private async sendPlain(
    vault: VaultHandle,
    interaction: ContractFunctionInteraction,
    options?: BaseServiceMethodOptions,
  ): Promise<VaultSend> {
    const sender = this.account.getAddress()
    const sendOptions = options?.sendOptions ?? (await this.getSendOptions(sender, options))
    return this.sendAndWait(
      async () => ({ interaction }),
      ({ txHash, receipt }) => ({ txHash, receipt }),
      {
        ...options,
        sendOptions: { ...sendOptions, from: sender, additionalScopes: [vault.address] },
      },
    )
  }
}

export type { ContractArtifact }
