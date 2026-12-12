/**
 * The account's calls on its card Vault. The account is the caller of every one, so the Vault sees
 * it as `msg_sender` and its owner check holds. A ClaimFPC-sponsored batch makes the FPC the
 * caller, so these calls pay with an Aztec SponsoredFPC fee method instead (`cardFeePaymentMethod`).
 *
 * Calls that move tokens go through the wallet's Oxide two-pass path (`buildTeeOperation`), as the
 * paylink escrow's calls do. The Vault's notes are spent with the Vault's own keys, which the PXE
 * holds after `register`.
 */
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { ContractArtifact, FieldLike } from "@aztec-labs/aztec.js/abi"
import { SponsoredFeePaymentMethod, type FeePaymentMethod } from "@aztec-labs/aztec.js/fee"
import {
  Contract,
  type BatchCall,
  type ContractFunctionInteraction,
  type SendInteractionOptions,
} from "@aztec-labs/aztec.js/contracts"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { AuthWitness } from "@aztec-labs/aztec.js/authorization"
import { registerContractInPXE } from "@obsidion/contracts"
import type { ObsidionWallet, TxHashCallback } from "../obsidion/ObsidionWallet.js"
import type { ObsidionAccount } from "../obsidion/alpha/account/ObsidionAccount.js"
import {
  getSponsoredFPCInstance,
  getSponsoredFpcArtifact,
} from "../feePaymentMethod/sponsored_fpc.js"
import { ServiceBase } from "../services/ServiceBase.js"
import { buildTeeOperation, type BuildTeeOperationSendOpts } from "../services/tee/teeOperation.js"
import { buildOperationCall } from "../services/paylink/claim/paylinkClaimSubmit.js"
import { makePaylinkSpendMetadataResolver } from "../services/paylink/claim/paylinkSpendMetadata.js"
import { registerPaylinkContractWithKeys } from "../services/paylink/escrow/paylinkKeys.js"
import type { TokenService } from "../services/token/TokenService.js"
import { emptyTransferMeta } from "@obsidion/core/constants"
import type { CardVault } from "./cardVault.js"

/** What the Vault's `get_state` returns, with each field as the contract names it. */
export type VaultStateRead = Record<string, bigint | boolean | { toString(): string }>

/** The Vault cannot be called for a reason the wallet can name. */
export class CardVaultError extends Error {
  constructor(readonly reason: "feeUnavailable" | "vaultNotDeployed", message: string) {
    super(message)
    this.name = "CardVaultError"
  }
}

/**
 * Pays the fee through Aztec's canonical SponsoredFPC, registering it in the PXE first. A network
 * without that contract (mainnet) has no such payer, and the call refuses.
 */
export async function cardFeePaymentMethod(wallet: ObsidionWallet): Promise<FeePaymentMethod> {
  const instance = await getSponsoredFPCInstance()
  if (!(await wallet.pxe.getContractInstance(instance.address))) {
    if (!(await wallet.node.getContract(instance.address)))
      throw new CardVaultError(
        "feeUnavailable",
        "this network has no SponsoredFPC to pay card fees",
      )
    await registerContractInPXE(wallet.pxe, instance, await getSponsoredFpcArtifact())
  }
  return new SponsoredFeePaymentMethod(instance.address)
}

/** A co-signed withdrawal, as the Co-signer returns it. */
export interface CoSignedWithdrawal {
  amount: bigint
  nonce: string
  expiry: string
  /** The 64-byte signature as hex. */
  signature: string
}

export interface CardTxOptions {
  operationId?: string
  /** Holds the send until the user confirms. */
  confirmGate?: Promise<unknown>
  /** Hears the hash before the node takes the transaction, so a flow saves it first. */
  onTxHash?: TxHashCallback
}

export class CardVaultService extends ServiceBase {
  private readonly artifact: ContractArtifact
  private readonly account: ObsidionAccount
  private readonly tokenService: TokenService
  private readonly fee: () => Promise<FeePaymentMethod>

  constructor(args: {
    wallet: ObsidionWallet
    account: ObsidionAccount
    tokenService: TokenService
    artifact: ContractArtifact
    teeSigner?: ConstructorParameters<typeof ServiceBase>[1]
    fee?: () => Promise<FeePaymentMethod>
  }) {
    super(args.wallet, args.teeSigner)
    this.account = args.account
    this.tokenService = args.tokenService
    this.artifact = args.artifact
    this.fee = args.fee ?? (() => cardFeePaymentMethod(args.wallet))
  }

  private get user(): AztecAddress {
    return this.account.getAddress()
  }

  private contract(vault: CardVault): Contract {
    return Contract.at(vault.instance.address, this.artifact, this.wallet)
  }

  /**
   * Gives the PXE the Vault's instance and keys, and makes the Vault a tag sender, so the account
   * reads the Vault's notes and the notes it pays out. Idempotent.
   */
  async register(vault: CardVault): Promise<void> {
    await registerPaylinkContractWithKeys({
      wallet: this.wallet,
      instance: vault.instance,
      artifact: this.artifact,
      keyMaterial: {
        publicKeys: vault.publicKeys,
        secretKey: vault.secretKey,
        fallbackKeyHash: vault.publicKeys.fbpkMHash,
      },
    })
    await this.wallet.registerSender(vault.instance.address)
  }

  private async sendOptions(
    extraScopes: AztecAddress[],
    o?: CardTxOptions,
  ): Promise<SendInteractionOptions> {
    // `onTxHash` is the wallet's own send option; `sendAndWait` hands the options on to it.
    return {
      from: this.user,
      additionalScopes: extraScopes,
      fee: { paymentMethod: await this.fee() },
      ...(o?.onTxHash ? { onTxHash: o.onTxHash } : {}),
    } as SendInteractionOptions
  }

  /** A call that moves no tokens: the account sends it as is. */
  private async sendPlain(
    vault: CardVault,
    interaction: ContractFunctionInteraction,
    o?: CardTxOptions,
  ): Promise<{ txHash: string }> {
    const sendOptions = await this.sendOptions([vault.instance.address], o)
    return this.sendAndWait(
      async () => ({ interaction }),
      ({ txHash }) => ({ txHash }),
      { sendOptions, operationId: o?.operationId, confirmGate: o?.confirmGate, silent: true },
    ).txPromise
  }

  /** A call whose Vault code moves tokens: it needs the enclave's signatures for the notes. */
  private async sendWithTokens(
    vault: CardVault,
    interaction: ContractFunctionInteraction,
    spends: "user" | "vault",
    authwits: AuthWitness[],
    o?: CardTxOptions,
  ): Promise<{ txHash: string }> {
    const fee = await this.fee()
    const key = {
      publicKeys: vault.publicKeys,
      secretKey: vault.secretKey,
      fallbackKeyHash: vault.publicKeys.fbpkMHash,
    }
    const { batchCall, sendOpts } = await buildTeeOperation(
      {
        wallet: this.wallet,
        node: this.wallet.node,
        paymentMethod: fee,
        operationId: o?.operationId,
        benchmarkFlow: "send",
      },
      this.user,
      {
        tokenContract: await this.tokenService.getTokenContract(),
        signer: this.getTeeSigner(),
        operations: [
          {
            kind: "outerCall",
            interaction,
            authwits,
            additionalScopes: [vault.instance.address],
          },
        ],
        buildOperationCall,
        resolveSpendMetadata:
          spends === "user"
            ? await this.account.makeSpendMetadataResolver()
            : makePaylinkSpendMetadataResolver(vault.instance, undefined, key),
        resolveDepositSpendMetadata:
          spends === "user" ? await this.account.makeDepositSpendMetadataResolver() : undefined,
      },
    )
    return this.sendAndWait<
      { interaction: BatchCall; sendOpts: BuildTeeOperationSendOpts },
      { txHash: string }
    >(
      async () => ({ interaction: batchCall, sendOpts }),
      ({ txHash }) => ({ txHash }),
      {
        sendOptions: await this.sendOptions([vault.instance.address], o),
        operationId: o?.operationId,
        confirmGate: o?.confirmGate,
        silent: true,
      },
    ).txPromise
  }

  /** Deploys the Vault. The constructor makes the account the owner and moves no tokens. */
  async deploy(vault: CardVault, o?: CardTxOptions): Promise<{ txHash: string }> {
    const p = vault.program
    const deployment = Contract.deploy(
      this.wallet,
      this.artifact,
      [
        AztecAddress.fromStringUnsafe(p.token),
        AztecAddress.fromStringUnsafe(p.cardConfig),
        AztecAddress.fromStringUnsafe(p.settlementAccount),
        p.rateCap,
        vault.keys.recoveryHash,
        vault.keys.authKeyHash,
        p.capsTxn,
        p.capsDay,
      ],
      "constructor",
      {
        salt: vault.keys.vaultSalt,
        publicKeys: vault.publicKeys,
        universalDeploy: true,
      },
    )
    const sendOptions = await this.sendOptions([vault.instance.address], o)
    return this.sendAndWait(
      async () => ({ interaction: deployment as unknown as ContractFunctionInteraction }),
      ({ txHash }) => ({ txHash }),
      {
        sendOptions: {
          ...sendOptions,
          // The Vault is private: nothing of it is published, so its class and instance stay off chain.
          skipClassPublication: true,
          skipInstancePublication: true,
        } as SendInteractionOptions,
        operationId: o?.operationId,
        confirmGate: o?.confirmGate,
        silent: true,
      },
    ).txPromise
  }

  /**
   * Moves `amount` from the account into the Vault. The authwit names the Vault as the caller of
   * `token.transfer(user, vault, amount, 0 meta, nonce)`, and the nonce is fresh so two deposits of
   * one amount do not collide.
   */
  async deposit(vault: CardVault, amount: bigint, o?: CardTxOptions) {
    const nonce = Fr.random()
    const token = await this.tokenService.getTokenContract()
    const pull = token.methods.transfer!(
      this.user,
      vault.instance.address,
      amount,
      emptyTransferMeta() as FieldLike[],
      nonce,
    )
    const witness = await this.wallet.createAuthWit(this.user, {
      caller: vault.instance.address,
      call: await pull.getFunctionCall(),
    })
    return this.sendWithTokens(
      vault,
      this.contract(vault).methods.deposit!(amount, nonce),
      "user",
      [witness],
      o,
    )
  }

  addCard(vault: CardVault, cardHash: Fr, o?: CardTxOptions) {
    return this.sendPlain(vault, this.contract(vault).methods.add_card!(cardHash), o)
  }

  setCaps(vault: CardVault, capsTxn: bigint, capsDay: bigint, o?: CardTxOptions) {
    return this.sendPlain(vault, this.contract(vault).methods.set_caps!(capsTxn, capsDay), o)
  }

  /** Starts an independent withdrawal. `completeExit` pays after the Vault's exit delay. */
  requestExit(vault: CardVault, amount: bigint, o?: CardTxOptions) {
    return this.sendPlain(vault, this.contract(vault).methods.request_exit!(amount), o)
  }

  completeExit(vault: CardVault, amount: bigint, o?: CardTxOptions) {
    return this.sendWithTokens(
      vault,
      this.contract(vault).methods.complete_exit!(amount),
      "vault",
      [],
      o,
    )
  }

  /** A co-signed withdrawal to the account. */
  withdraw(vault: CardVault, signed: CoSignedWithdrawal, o?: CardTxOptions) {
    const bytes = Array.from(Buffer.from(signed.signature, "hex"))
    if (bytes.length !== 64) throw new Error("the co-signature must be 64 bytes")
    return this.sendWithTokens(
      vault,
      this.contract(vault).methods.withdraw!(
        signed.amount,
        new Fr(BigInt(signed.nonce)),
        BigInt(signed.expiry),
        bytes,
      ),
      "vault",
      [],
      o,
    )
  }

  /** Names the account that owns the Vault from now on, after the Vault's owner-change delay. */
  changeOwner(vault: CardVault, newOwner: AztecAddress, o?: CardTxOptions) {
    return this.sendPlain(vault, this.contract(vault).methods.change_owner!(newOwner), o)
  }

  /** Takes the Vault with the recovery secret, for an account that lost every device. */
  recoverOwner(vault: CardVault, newOwner: AztecAddress, o?: CardTxOptions) {
    return this.sendPlain(
      vault,
      this.contract(vault).methods.recover_owner!(newOwner, vault.keys.recoverySecret),
      o,
    )
  }

  private async read<T>(vault: CardVault, method: "get_state" | "get_config" | "get_cards") {
    const { result } = await this.contract(vault).methods[method]!().simulate({
      from: this.user,
      additionalScopes: [vault.instance.address],
    })
    return result as T
  }

  readState(vault: CardVault) {
    return this.read<VaultStateRead>(vault, "get_state")
  }

  readConfig(vault: CardVault) {
    return this.read<Record<string, unknown>>(vault, "get_config")
  }

  /** The card hashes the Vault holds. */
  async readCards(vault: CardVault): Promise<Fr[]> {
    const cards = await this.read<{ storage: unknown[]; len: bigint | number } | unknown[]>(
      vault,
      "get_cards",
    )
    const list = Array.isArray(cards) ? cards : cards.storage.slice(0, Number(cards.len))
    return list.map((c) => new Fr(BigInt(String(c))))
  }
}
